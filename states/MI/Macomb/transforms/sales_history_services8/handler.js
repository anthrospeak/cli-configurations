const url =
  'https://services8.arcgis.com/oGUlQVwqEiX7aF12/arcgis/rest/services/Property_Sales/FeatureServer/0/query'
const fields =
  'parcel_num,bsa_id,property_class,property_city,property_zip,property_address,property_addr_num,address,last_sale_date,last_sale_price,res_yr_built,com_yr_built,res_flr_area,com_flr_area,res_tot_bsmt_area,res_style,com_occupancy'
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const bad =
  /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|NOT ASSIGNED|NO NAME|NO STREET|NONE|NULL|VACANT|ADDRESS|TBD|TBA|PLACEHOLDER|REDACTED|MULTIPLE|VARIOUS|UNAVAILABLE|NA|N\/A|P ?O BOX|TEST|NOT APPLICABLE|NOT AVAILABLE)\b/
function site(map, assessment, place, community) {
  const locality = /^([A-Z][A-Z '-]+), MI (48\d{3})(?:-(\d{4}))?$/.exec(clean(place))
  const line = clean(assessment).replace(/ VACANT$/, '')
  const second = clean(map)
  if (
    !locality ||
    !line ||
    !second ||
    bad.test(line) ||
    bad.test(second) ||
    bad.test(locality[1]) ||
    locality[3] === '0000'
  )
    throw Error('Missing or placeholder property address')
  const marker = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const unit1 = line.match(marker)?.[1],
    unit2 = second.match(marker)?.[1]
  const unit = unit1 || unit2 || null
  if ((unit1 && unit2 && unit1 !== unit2) || /^0+$/.test(unit))
    throw invalidSourceRecord;
  const aliases = {
    COURT: 'CT',
    ROAD: 'RD',
    DRIVE: 'DR',
    STREET: 'ST',
    AVENUE: 'AVE',
    LANE: 'LN',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  const canon = (s) =>
    s
      .replace(marker, '')
      .replace(/ [A-Z]+$/, (word) =>
        Object.hasOwn(aliases, word.slice(1)) ? ' ' + aliases[word.slice(1)] : word,
      )
  const full = canon(line),
    gis = canon(second)
  const number = full.split(' ')[0]
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing property number')
  // Vacant sites can have only a street on the map. The assessment must print the number.
  const mapped = /^\d/.test(gis) ? gis : number + ' ' + gis
  const longer = full.length >= mapped.length ? full : mapped
  const words = longer.split(' ').slice(1)
  const dir = /^(?:N|S|W|E|NW|NE|SW|SE)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Rd Dr Ct Blvd Ln Cir Way Trl Pkwy Pl Hwy Ter Sq Loop Cv Path Run Park Walk Trce Grv Crk Gln Cmn Hts Holw Lk Lks Pt Rdg Row Xing Mews Aly Bnd Plz Vw'
      .split(' ')
      .find((k) => k.toUpperCase() === words.at(-1))
  if (
    !suffix ||
    (full !== mapped &&
      (post || longer.slice(0, longer.lastIndexOf(' ')) !== (longer === full ? mapped : full)))
  )
    throw Error('Ambiguous or conflicting streets')
  words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9' -]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    words.some((w) => dir.test(w)) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|LOT|BOX|FL|FLOOR|RM)\b/.test(name) ||
    (/\b\d+\b/.test(name) && !/^\d+ MILE$/.test(name))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit,
    city_name: locality[1],
    state_code: 'MI',
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
    county_name: 'Macomb',
    country_code: 'US',
  }
  if (community !== undefined) {
    if (!/^[A-Z][A-Z '-]+$/.test(clean(community)) || bad.test(clean(community)))
      throw Error('Invalid community')
    address.municipality_name = clean(community)
  }
  return address
}
function valid(id) {
  return typeof id === 'string' && /^12-\d{2}-\d{2}-\d{3}-\d{3}$/.test(id)
}
function query(id) {
  return {
    where: ["parcel_num='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.parcel_num !== id ||
    a.bsa_id !== id
  )
    throw invalidSourceRecord;
  if (clean(a.property_city) !== 'WARREN' || !/^48\d{3}(?:-\d{4})?$/.test(clean(a.property_zip)))
    throw Error('Missing or conflicting Warren property locality')
  const address = site(
    a.address,
    a.property_address,
    clean(a.property_city) + ', MI ' + clean(a.property_zip),
  )
  if (a.property_addr_num !== address.street_number) throw invalidSourceRecord;
  const x = f.geometry?.x,
    y = f.geometry?.y
  if (
    data.geometryType !== 'esriGeometryPoint' ||
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -83.12 ||
    x > -82.93 ||
    y < 42.43 ||
    y > 42.56
  )
    throw Error('Invalid Warren point')
  if (!Number.isSafeInteger(a.last_sale_date)) throw Error('Missing sale date')
  const stamp = new Date(a.last_sale_date).toISOString()
  if (
    !/^20\d\d-\d\d-\d\dT0[045]:00:00\.000Z$/.test(stamp) ||
    stamp.slice(0, 10) > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  if (a.last_sale_price != null && (!Number.isSafeInteger(a.last_sale_price) || a.last_sale_price < 0))
    throw Error('Invalid Warren sale price')
  return {
    a,
    address,
    location: { longitude: x, latitude: y, township: null, range: null, section: null, block: null },
    day: stamp.slice(0, 10),
  }
}
// Count same-day consideration across the entire city layer without retrieving other parcels.
function countQuery({ a, day }) {
  const end = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  return {
    where: [
      "last_sale_date >= DATE '" +
        day +
        "' AND last_sale_date < DATE '" +
        end +
        "' AND last_sale_price=" +
        a.last_sale_price,
    ],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
function count(data) {
  if (data.error || data.exceededTransferLimit || !Number.isSafeInteger(data.count) || data.count < 1)
    throw Error('Invalid Warren sale count')
  return data.count
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures.find((c) => c.name === 'parcel')?.request
  const id = /^parcel_num='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to })
  async function read(name, endpoint, expected) {
    const request = captures.find((c) => c.name === name)?.request,
      q = request?.multiValueQueryString
    if (
      request?.url !== endpoint ||
      request.method !== 'GET' ||
      request.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Macomb request')
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function emit(type, value, relation, key = type, sources = ['parcel']) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
    if (relation) await link('property_has_' + relation, 'property', key)
  }
  const result = parcel(await read('parcel', url, query(id)), id)
  const { a, address, location } = result
  if (captures.length !== (a.last_sale_price > 0 ? 2 : 1)) throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Michigan Treasury real property classes distinguish use from improvement status.
  const cls = String(a.property_class)
  if (/^[1-4]0[1237]$/.test(cls))
    property.property_usage_type = ['Agricultural', 'Commercial', 'Industrial', 'Residential'][
      Number(cls[0]) - 1
    ]
  if (/^[1-6]01$/.test(cls)) property.build_status = 'Improved'
  if (/^[1-6]02$/.test(cls)) property.build_status = 'VacantLand'

  const years = [a.res_yr_built, a.com_yr_built].filter((v) => v != null && v !== 0)
  if (
    years.some((v) => !Number.isInteger(v) || v < 1700 || v > new Date().getUTCFullYear()) ||
    (property.build_status === 'VacantLand' && years.length)
  )
    throw invalidSourceRecord;
  if (years.length === 1) property.property_structure_built_year = years[0]

  await emit('property', property)
  await emit('normalized_address', address, 'address')
  await emit('location', location, 'location')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A')
            .replaceAll('(', '%28')
            .replaceAll(')', '%29'),
      )
      .join('&')
  await emit('file', { name: 'City of Warren Property Sales' + ' ' + id, original_url }, 'file')
  const sale = { ownership_transfer_date: result.day }
  const sources = ['parcel']
  if (a.last_sale_price > 0) {
    const frequency = count(await read('price', url, countQuery(result)))
    if (frequency === 1) sale.purchase_price_amount = a.last_sale_price
    sources.push('price')
  }
  await emit('sales_history', sale, 'sales_history', 'sales_history', sources)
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
