// Franklin OperationalLayers. Both requests take the original PIN directly.
const root = 'https://franklincountymaps.net/arcgis/rest/services/OperationalLayers/MapServer/'
const layers = { parcel: 0, site: 1 }
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) =>
  typeof id === 'string' && /^(?!0000-00-0000|9999-99-9999)\d{4}-\d{2}-\d{4}$/.test(id)
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function extract(data, k, id) {
  const f = data.features?.[0]
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    f?.attributes?.PIN !== id ||
    !Number.isSafeInteger(f.attributes.OBJECTID) ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry
  )
    throw invalidSourceRecord;
  return f
}
function verify({ parcel, site }) {
  const p = parcel.attributes,
    s = site.attributes,
    city = clean(s.Post_Comm).toUpperCase()
  if (
    !/^(?!000000|999999)\d{6}$/.test(p.PARID) ||
    p.CUR !== 'Y' ||
    !clean(p.ALTID) ||
    clean(p.ALTID) !== clean(s.PID) ||
    s.State !== 'NC' ||
    !Number.isSafeInteger(s.Add_Number) ||
    clean(s.AddNum_Suf) ||
    !clean(s.L_FullName) ||
    clean(s.L_FullAddress) !== s.Add_Number + ' ' + clean(s.L_FullName) ||
    !/^27\d{3}$/.test(s.Post_Code) ||
    (s.LOT_NO && p.SUBLOT && clean(s.LOT_NO) !== clean(p.SUBLOT))
  )
    throw Error('Inconsistent or ambiguous Franklin map record')
  return { ...address(clean(s.L_FullAddress), city, 'NC', s.Post_Code, ''), county_name: 'Franklin' }
}
function sale(p) {
  if (!Number.isSafeInteger(p.SALEDT) || p.SALEDT % 86400000 !== 0)
    throw Error('Missing or incomplete GIS sale date')
  const iso = new Date(p.SALEDT).toISOString().slice(0, 10)
  if (iso < '1901-01-01' || iso === '1970-01-01' || iso > '2100-01-01')
    throw Error('Invalid GIS sale date')
  // PRICE is unqualified and this layer has no parcel allocation indicator.
  return { ownership_transfer_date: iso }
}
function address(line, city, state, postal, unit) {
  const bad =
    /\b(?:UNASSIGNED|TBD|NO NAME|UNKNOWN|UNNAMED|UNAVAILABLE|NONE|NA|NULL|MISSING|UNDEFINED|TEST|VARIOUS|MULTIPLE|VACANT|NOT ASSIGNED|ADDRESS|REDACTED|UNDETERMINED|NOT AVAILABLE|UNK|X+)\b/i
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 '.-]+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4})?)?$/.exec(postal)
  if (
    !m ||
    /^99999/.test(m[1]) ||
    bad.test(line + ' ' + city + ' ' + unit) ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?:[A-Z0-9]+(?:-[A-Z0-9]+)?)?$/.test(unit) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|PO BOX|P O BOX|AND|OR)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const tokens = m[2].split(' ')
  const dir = (x) => /^(N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'
      .split(' ')
      .find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    tokens.some(dir) ||
    tokens.some((x) => /^(?:RD|STREET|DR|LN|CT|AVE)$/.test(x))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    latitude < 35.7 ||
    latitude > 36.6 ||
    longitude < -79 ||
    longitude > -77.7
  )
    throw invalidSourceRecord;
  return { latitude, longitude }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  const caps = input.captures.captures,
    records = {}
  let id
  if (caps.length !== 2) throw Error('Expected both map captures')
  for (const [key, n] of Object.entries(layers)) {
    const req = caps.find((c) => c.name === key)?.request,
      q = req?.multiValueQueryString
    id ??= /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
    const expected = query(id)
    if (
      req?.url !== root + n + '/query' ||
      req.method !== 'GET' ||
      !valid(id) ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw invalidSourceRecord;
    records[key] = extract(JSON.parse(await readCapture(key)), key, id)
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    if (input.capture_documents?.[key])
      await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const original_url =
      req.url +
      '?' +
      Object.entries(q)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace('*', '%2A').replace(/'/g, '%27'))
        .join('&')
    await entity(
      'file',
      'file_' + key,
      { name: 'Franklin County GIS ' + key + ' ' + id, original_url },
      key,
    )
  }
  const site = verify(records),
    p = records.parcel.attributes,
    geom = records.site.geometry,
    coords = point(geom.x, geom.y)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    zoning: clean(p.ZONING) || null,
    subdivision: clean(p.SUBDIV) || null,
  }
  await entity('property', 'property', property, 'parcel')
  await entity('normalized_address', 'normalized_address', site, 'site')
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    { ...coords, lot: clean(p.SUBLOT) || null, block: null, township: null, section: null, range: null },
    'site',
    'parcel',
  )
  await link('property_has_location', 'property', 'location')
  for (const k of Object.keys(layers)) await link('property_has_file', 'property', 'file_' + k)
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  await link('property_has_parcel', 'property', 'parcel')
  await entity('geometry', 'geometry_site', coords, 'site')
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry_site')
  const rings = records.parcel.geometry.rings
  if (!rings?.length) throw invalidSourceRecord;
  for (const [i, ring] of rings.entries()) {
    if (
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.slice(1).reduce((area, [x, y], j) => area + (x - ring[j][0]) * (y + ring[j][1]), 0) <= 0
    )
      throw invalidSourceRecord;
    const key = 'geometry_parcel_' + i
    await entity('geometry', key, { polygon: ring.map(([x, y]) => point(x, y)) }, 'parcel')
    await link('parcel_has_geometry', 'parcel', key)
  }
  const lot = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  }
  if (!/^\d*\.?\d+$/.test(p.ACRES) || !(Number(p.ACRES) > 0)) throw Error('Unsupported acreage')
  lot.lot_size_acre = Number(p.ACRES)
  lot.lot_area_sqft = Math.round(lot.lot_size_acre * 43560)
  await entity('lot', 'lot', lot, 'parcel')
  await link('property_has_lot', 'property', 'lot')
  function party(value) {
    if (
      !value ||
      /\b(?:UNKNOWN|DECEASED|ET AL|ESTATE|HEIRS|TRUSTEE|AND|OR|JR|SR|II|III|IV|TRUST|FAMILY|NONE|ATTY|DBA|FKA)\b|&/.test(
        value,
      )
    )
      return
    if (/ (LLC|CORP|INC|LTD|CORPORATION|COMPANY|LP)\.?$/.test(value))
      return ['company', { name: value, sunbiz_document_number: null }]
    if (
      !/^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z][A-Z'-]*)?$/.test(value) ||
      /\b(BANK|CHURCH|COUNTY|TOWN|REALTY|HOLDINGS|PROPERTIES|ASSOCIATES|MORTGAGE|CONSTRUCTION)\b/.test(
        value,
      )
    )
      return
    const [last_name, first_name, middle_name = null] = value
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
      .split(' ')
    return [
      'person',
      {
        first_name,
        last_name,
        middle_name,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }

  const parties = [p.OWN1, p.OWN2].map(clean).map(party).filter(Boolean)
  let mail
  if (parties.length && !clean(p.ADDR2) && !(p.STATECODE === 'NC' && !/^2[78]/.test(p.ZIP1))) {
    try {
      mail = address(clean(p.ADDR1), clean(p.CITYNAME), clean(p.STATECODE), clean(p.ZIP1), '')
    } catch {}
    if (mail?.city_name) await entity('normalized_address', 'normalized_address_mail', mail, 'parcel')
  }
  for (const [i, [type, data]] of parties.entries()) {
    const key = type + '_owner_' + i
    await entity(type, key, data, 'parcel')
    await link(type + '_has_property', key, 'property')
    if (mail?.city_name) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
  if (p.SALEDT != null) {
    await entity('sales_history', 'sales_history', sale(p), 'parcel')
    await link('property_has_sales_history', 'property', 'sales_history')
    if (
      typeof p.DeedBook === 'string' &&
      typeof p.DeedPage === 'string' &&
      /^\d+$/.test(p.DeedBook) &&
      /^\d+$/.test(p.DeedPage)
    ) {
      await entity('deed', 'deed', { book: p.DeedBook, page: p.DeedPage }, 'parcel')
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file_parcel')
    }
  }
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
