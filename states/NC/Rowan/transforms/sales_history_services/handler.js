const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]*$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  // Rowan supplies a street name without a suffix on NC OneMap.
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*?)(?: (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING))?(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    /^99999/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] ? m[4][0] + m[4].slice(1).toLowerCase() : null,
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Rowan',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !/^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]*$/.test(id) ||
    p.parno !== id ||
    p.stcntyfips !== '37159' ||
    p.cntyname !== 'Rowan' ||
    p.stfips !== '37' ||
    p.cntyfips !== '159' ||
    (p.nparno && p.nparno !== '37159_' + id) ||
    (p.stname && !['NC', 'North Carolina'].includes(p.stname)) ||
    p.sstate !== 'NC'
  )
    throw invalidSourceRecord;
  if (!['Y', 'N'].includes(p.struct)) throw Error('Uncertain structure status')
  if (!clean(p.saddno) || !clean(p.saddstname)) throw Error('Missing dedicated street')
  const site = situs(p.siteadd, p.sunit, p.scity, p.szip)
  for (const [raw, expected] of [
    [p.saddno, site.street_number],
    [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name],
    [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
  ]) {
    if (clean(raw) && clean(raw) !== clean(expected)) throw Error('Conflicting dedicated situs field')
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Conflicting dedicated street')
  return { p, site }
}

function lastSale(p) {
  // Only the published Last Sale Date can support a transfer.
  const printed = clean(p.saledatetx)
  const m = /^(\d{4})-?(\d\d)-?(\d\d)(?:T00:00:00Z)?$/.exec(printed)
  const text = m ? m.slice(1).join('-') : null
  const stamp =
    Number.isSafeInteger(p.saledate) && p.saledate !== 0
      ? new Date(p.saledate).toISOString().slice(0, 10)
      : null
  if ((p.saledate != null && !stamp) || (printed && !text) || (text && stamp && text !== stamp))
    throw Error('Invalid or conflicting sale date')
  const date = text || stamp
  if (
    !date ||
    date <= '1900-01-01' ||
    date >= '2100-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return null
  return date
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  const id = /^stcntyfips='37159' AND parno='((?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]*)'$/.exec(
    q?.where?.[0],
  )?.[1]
  if (
    request.method !== 'GET' ||
    request.url !== endpoint ||
    !id ||
    q.where.length !== 1 ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site } = parcel(data, id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  const property = {
    parcel_identifier: p.parno,
    property_legal_description_text: clean(p.legdecfull) || null,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    property.property_structure_built_year = p.structyear
  }
  const usage = {
    'SINGLE FAMILY RES': 'Residential',
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.parusedesc)]
  if (clean(p.parusedesc) === 'SINGLE FAMILY RES' && p.struct === 'Y') property.number_of_units = 1
  if (usage) property.property_usage_type = usage
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const point = data.features[0].centroid
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(point?.x) ||
    !Number.isFinite(point?.y) ||
    Math.abs(point.x) > 180 ||
    Math.abs(point.y) > 90
  )
    throw Error('Invalid parcel centroid')
  await put('location', {
    longitude: point.x,
    latitude: point.y,
    block: /\bBLK ([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    lot: /\b(?:LOT |L(?=\d))([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    range: null,
    section: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  const date = lastSale(p)
  if (!date) throw invalidSourceRecord;
  await put('sales_history', { ownership_transfer_date: date })
  await link('property_has_sales_history', 'property', 'sales_history')
  await put('file', {
    name: 'Rowan County NC OneMap parcel ' + p.parno,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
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
