// State of Colorado OIT public parcels, Elbert County. No resale.
const url =
  'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query'
const county = "countyFips IN ('039','39')"
const valid = (id) => typeof id === 'string' && /^[1-9]\d{9}$/.test(id)
function one(data) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !valid(a?.parcel_id) ||
    !['39', '039'].includes(a.countyFips) ||
    a.countyName !== 'Elbert' ||
    a.sharing !== 'Public' ||
    !a.situsAdd ||
    !a.sitAddCty
  )
    throw invalidSourceRecord;
  return a
}
function query(id) {
  return {
    where: [county + " AND parcel_id='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
// The snapshot does not identify instruments. Suppress possible shared consideration.
function countQuery(a) {
  if (!a.salePrice || a.salePrice === '0' || !a.saleDate) return null
  if (!/^[0-9]+(?:\.\d{1,2})?$/.test(a.salePrice) || !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(a.saleDate))
    throw Error('Unexpected sale format')
  return {
    where: [county + " AND saleDate='" + a.saleDate + "' AND salePrice='" + a.salePrice + "'"],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
const allowed = /^(parcel|frequency)$/
const clean = (s) =>
  String(s ?? '')
    .replace(/[\s�]+/g, ' ')
    .trim()
function check(value, msg) {
  if (!value) throw Error(msg)
}
function money(s) {
  check(/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s), 'Invalid amount')
  const n = Number(s.replace(/[$,]/g, ''))
  check(Number.isFinite(n) && n < 1e12, 'Out-of-range amount')
  return n
}
function day(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d{2})$/.exec(s)
  check(m, 'Missing transfer date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  check(
    new Date(iso).toISOString().slice(0, 10) === iso && iso !== '1899-12-30' && iso !== '1900-01-01',
    'Invalid sale date',
  )
  return iso
}
function address(line, town, zip, state = 'CO', county = 'Elbert') {
  const street = clean(line).toUpperCase(),
    city = clean(town).toUpperCase()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|SW|NE|SE) )?([A-Z0-9][A-Z0-9 '.-]*?) (ST|AVE|RD|DR|PL|CIR|WAY|LN|CT|BLVD|PKWY|TRL|LOOP|TER|PT|HWY|SQ)(?: (N|S|E|W|NW|SW|NE|SE))?(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(
      street,
    )
  check(
    m &&
      !/\b(?:ST|AVE|RD|DR|LN|CT|WAY|BLVD|TRL|PL) \d/.test(m[3]) &&
      /[A-Z]/.test(m[3]) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      /^[A-Z]{2}$/.test(state) &&
      !/\b(?:TBD|UNKNOWN|UNNAMED|NONE|NULL|VACANT|UNASSIGNED|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNDETERMINED|UNSPECIFIED|UNLOCATED|NOT APPLICABLE|PENDING|UNAVAILABLE|NA|N A|NOT AVAILABLE|UNDEFINED|NO LOCATION|UNINCORPORATED|LOT|UNIT|BOX|STE|APT|SUITE|SPACE)\b/.test(
        [m[3], city, m[6]].join(' '),
      ) &&
      (!zip || /^(?!00000)\d{5}(?:-\d{4})?$/.test(zip)),
    'Missing or ambiguous property address',
  )
  return {
    country_code: 'US',
    state_code: state,
    county_name: county || undefined,
    city_name: city,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
  }
}
function propertyOf(id, legal, zoning) {
  check(legal, 'Missing legal description')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (zoning) property.zoning = zoning
  const sub = /Subdivision:\s*(.+?)(?=\s+(?:Lot|Block|Unit|Tract):|$)/i.exec(legal)
  if (sub) property.subdivision = sub[1]
  const location = {}
  for (const key of ['lot', 'block', 'township', 'range', 'section']) {
    const match = new RegExp('\\b' + key + ':\\s*([0-9A-Z.-]+?)(?=Subdivision:|\\s|$)', 'i').exec(legal)
    location[key] = match?.[1] || null
  }
  return { property, location }
}

function grouped(s) {
  return /multiple|multi[- ]?(?:parcel|lot|account)|bulk|assemblage|lots?\s+\w+\s*(?:and|&|,|\/)|\d+\s+(?:parcels|lots|accounts)|includes? (?:other|additional)|part of|combined|package|\b(?:multiple|several)\s+(?:properties|tracts)|\b(?:lots|parcels|tracts)\b|multi[- ]?property/i.test(
    s,
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const requests = {},
    pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  async function entity(name, data, keys) {
    await writeJson(name, data)
    for (const k of new Set(keys)) {
      check(requests[k], 'Missing evidence ' + k)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + k,
      )
    }
  }
  function verify(id) {
    for (const value of [
      input.parcel_id,
      input.parcel?.parcel_identifier,
      input.captures.request_identifier,
    ])
      check(value == null || value === id, 'Conflicting parcel identifier')
  }
  for (const { name: k, request: r } of input.captures.captures) {
    check(!requests[k] && allowed.test(k), 'Unexpected capture')
    requests[k] = r
    pages[k] = JSON.parse(await readCapture(k))
    const key = 'source_http_request_' + k
    await writeJson(key, r)
    await link('source_http_request_has_source_document', key, input.capture_documents[k])
  }
  const data = pages.parcel,
    a = one(data),
    id = a.parcel_id
  verify(id)
  function source(key, q) {
    const r = requests[key],
      params = r?.multiValueQueryString
    check(
      r?.method === 'GET' &&
        r.url === url &&
        Object.keys(params).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(q[k]) === JSON.stringify(params[k])),
      'Invalid query ' + key,
    )
  }
  source('parcel', query(id))
  const keys = ['parcel']
  const addr = address(a.situsAdd, a.sitAddCty, a.sitAddZip)
  const { property, location } = propertyOf(id, a.legalDesc, a.zoningCode)
  for (const k of ['lot', 'block']) {
    if (a[k]) check(!location[k] || a[k] === location[k], 'Conflicting ' + k)
    if (a[k]) location[k] = a[k]
  }
  if (a.subName) {
    check(!property.subdivision || property.subdivision === a.subName, 'Conflicting subdivision')
    property.subdivision = a.subName
  }
  if (a.landUseDsc === 'Residential') property.property_usage_type = 'Residential'
  await entity('property', property, keys)
  await entity('location', location, keys)
  await entity('normalized_address', addr, keys)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  const filter = countQuery(a),
    saleKeys = ['parcel']
  if (filter) {
    source('frequency', filter)
    check(
      !pages.frequency.error &&
        !pages.frequency.exceededTransferLimit &&
        Number.isInteger(pages.frequency.count) &&
        pages.frequency.count >= 1,
      'Invalid sale count',
    )
    saleKeys.push('frequency')
  } else check(!pages.frequency, 'Unexpected price count')
  if (a.saleDate) {
    const sale = { ownership_transfer_date: day(a.saleDate) }
    if (filter && pages.frequency.count === 1 && !grouped(a.legalDesc) && money(a.salePrice) > 0)
      sale.purchase_price_amount = money(a.salePrice)
    await entity('sales_history', sale, saleKeys)
    await link('property_has_sales_history', 'property', 'sales_history')
  } else throw Error('Missing sale date')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replace(/'/g, '%27')
            .replace(/\(/g, '%28')
            .replace(/\)/g, '%29')
            .replace(/\*/g, '%2A'),
      )
      .join('&')
  await entity('file', { name: 'Colorado public parcel ' + id, original_url }, keys)
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
