const url =
  'https://utility.arcgis.com/usrsvcs/servers/2f8769d75cee41879cbdc82dde37a94c/rest/services/HartfordOpenDataTables/FeatureServer/5/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw invalidSourceRecord;
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// City of Hartford Assessor, recorded sales from 1 October 2020.
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d{3}-\d{3}-\d{3}$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return {
    where: ["ParcelID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    orderByFields: ['SaleDate DESC,OBJECTID DESC'],
    f: ['json'],
  }
}
function count(j) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Number.isSafeInteger(j.count) ||
    j.count < 1
  )
    throw Error('Invalid allocation response')
  return j.count
}
function parse(j, id) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Array.isArray(j.features) ||
    !j.features.length
  )
    throw invalidSourceRecord;
  let site, prop, account
  const sales = []
  for (const { attributes: a } of j.features) {
    if (
      a.ParcelID !== id ||
      !Number.isSafeInteger(a.PropertyID) ||
      a.PropertyID <= 0 ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      !Number.isSafeInteger(a.LocationStartNumber) ||
      !Number.isSafeInteger(a.SaleDate) ||
      a.SaleDate % 86400000 ||
      a.SaleDate < Date.parse('2020-10-01')
    )
      throw invalidSourceRecord;
    const here = address(
      a.LocationStartNumber + ' ' + a.StreetNameAndWay,
      null,
      null,
      a.ApartmentUnitNumber,
    )
    if (
      site &&
      (account !== a.PropertyID ||
        JSON.stringify(site) !== JSON.stringify(here))
    )
      throw invalidSourceRecord;
    if (!site) {
      site = here
      account = a.PropertyID
      if (
        !Number.isInteger(a.LivingUnits) ||
        a.LivingUnits < 1 ||
        !/^(?:ONE|TWO|THREE|FOUR) FAMILY$|^CONDO/.test(clean(a.AssrLandUse)) ||
        (/CONDO/.test(clean(a.AssrLandUse)) && !site.unit_identifier)
      )
        throw invalidSourceRecord;
      prop = {
        parcel_identifier: a.ParcelID,
        property_type: site.unit_identifier ? 'Unit' : 'Building',
        property_usage_type: 'Residential',
        number_of_units: a.LivingUnits,
        property_legal_description_text: null,
      }
    }
    const iso = new Date(a.SaleDate).toISOString().slice(0, 10),
      price = a.SalePrice
    if (sales.length && sales.at(-1).iso <= iso)
      throw invalidSourceRecord;
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw invalidSourceRecord;
    let filter
    if (price > 1) {
      const clauses = [
        "(SaleDate=DATE '" + iso + "' AND SalePrice=" + price + ')',
      ]
      const ref = clean(a.LegalReference).match(/^(\d+)[ \/-](\d+)$/)
      if (ref && +ref[1] && +ref[2])
        clauses.push(
          'LegalReference IN (' +
            [' ', '-', '/']
              .map((s) => "'" + ref[1] + s + ref[2] + "'")
              .join(',') +
            ')',
        )
      filter = {
        where: [clauses.join(' OR ')],
        returnCountOnly: ['true'],
        f: ['json'],
      }
    }
    sales.push({ iso, price, filter })
  }
  return { site, prop, sales }
}

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, key = type) {
    await writeJson(key, obj)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_source',
    )
  }
  async function evidence(name, req) {
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }

  const used = new Set()
  async function read(name, expected) {
    const req = caps.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      !q ||
      req.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
      )
    )
      throw Error('Conflicting source request')
    used.add(name)
    await evidence(name, req)
    return JSON.parse(await readCapture(name))
  }
  const id = caps
    .find((c) => c.name === 'source')
    ?.request.multiValueQueryString?.where?.[0]?.match(/='([^']+)'$/)?.[1]
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { a, site, prop, sales } = parse(await read('source', query(id)), id)

  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  const params = Object.entries(query(id))
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replace(/'/g, '%27').replace(/[*]/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'Parcel ' + id + '.json',
    original_url: url + '?' + params,
  })
  await link('property_has_file', 'property', 'file')

  for (const [i, s] of sales.entries()) {
    const value = { ownership_transfer_date: s.iso },
      key = 'sales_history_' + i,
      check = 'allocation' + i
    if (s.filter && count(await read(check, s.filter)) === 1)
      value.purchase_price_amount = s.price
    await emit('sales_history', value, key)
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (s.filter)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + check,
      )
    if (i === 0) await link('sales_history_has_file', key, 'file')
  }

  if (used.size !== caps.length) throw Error('Unexpected capture')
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
