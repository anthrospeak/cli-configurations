const url = 'https://gis.orangecountync.gov/arcgis/rest/services/WebIdentifyService/MapServer/find'
const valid = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
const query = (id) => ({
  searchText: [id],
  searchFields: ['PIN'],
  layers: ['0,6'],
  contains: ['false'],
  returnGeometry: ['true'],
  sr: ['4326'],
  f: ['json'],
})
const clean = (v) => (v == null || v === 'Null' ? '' : v.trim().replace(/\s+/g, ' ').toUpperCase())
function record(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.results?.length !== 2 ||
    data.results.some((r) => r.value !== id || r.foundFieldName !== 'PIN' || r.attributes.PIN !== id)
  )
    throw invalidSourceRecord;
  const parcel = data.results.find((r) => r.layerId === 6 && r.layerName === 'Parcels')
  const site = data.results.find((r) => r.layerId === 0 && r.layerName === 'Addresses')
  const a = site?.attributes,
    p = parcel?.attributes
  if (
    p?.PINSTATUS !== 'ACTIVE' ||
    a?.Status !== 'Active' ||
    a.County !== 'ORANGE COUNTY' ||
    a.Country !== 'US' ||
    a.State !== 'NC' ||
    a.PrimaryFlag !== 'YES' ||
    !clean(a.Add_St)
  )
    throw invalidSourceRecord;
  return { p, a, parcel, site }
}
function address(a) {
  const dir = (v) =>
    ({
      NORTH: 'N',
      SOUTH: 'S',
      EAST: 'E',
      WEST: 'W',
      NORTHWEST: 'NW',
      SOUTHWEST: 'SW',
      NORTHEAST: 'NE',
      SOUTHEAST: 'SE',
    })[clean(v)] || clean(v)
  const num = clean(a.HouseNum),
    name = clean(a.Name),
    pre = dir(a.DirPrefix),
    post = dir(a.DirSuffix)
  const unit = clean(a.UnitNum),
    city = clean(a['Postal Community Name']),
    zip = clean(a['Postal Code']),
    plus = clean(a['ZIP Plus 4'])
  const type = clean(a['Legacy Street Name Type'])
  const forms = {
    RD: 'ROAD',
    DR: 'DRIVE',
    LN: 'LANE',
    ST: 'STREET',
    CT: 'COURT',
    TRL: 'TRAIL',
    AVE: 'AVENUE',
    CIR: 'CIRCLE',
    PL: 'PLACE',
    HWY: 'HIGHWAY',
    BLVD: 'BOULEVARD',
    WAY: 'WAY',
    TER: 'TERRACE',
    PKWY: 'PARKWAY',
    LOOP: 'LOOP',
    RUN: 'RUN',
    PATH: 'PATH',
    XING: 'CROSSING',
    TRCE: 'TRACE',
    PT: 'POINT',
    CV: 'COVE',
    WALK: 'WALK',
  }
  const line = [num, pre, name, type, post].filter(Boolean).join(' ')
  const street = clean(a.Add_St)
  if (
    !/^[1-9]\d*$/.test(num) ||
    (clean(a['Address Number']) && num !== clean(a['Address Number'])) ||
    num !== clean(a.Address) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    name !== clean(a['Street Name']) ||
    (clean(a['Legacy Street Name']) && name !== clean(a['Legacy Street Name'])) ||
    [pre, post].some((x) => x && !/^(N|NE|NW|S|SE|SW|E|W)$/.test(x)) ||
    pre !== dir(a['Street Name Pre Directional']) ||
    pre !== clean(a['Legacy Street Name Pre Directional']) ||
    post !== dir(a['Street Name Post Directional']) ||
    post !== clean(a['Legacy Street Name Post Directional']) ||
    !forms[type] ||
    forms[type] !== clean(a.Type) ||
    forms[type] !== clean(a['Street Name Post Type']) ||
    [
      'BuildNum',
      'Building',
      'Floor',
      'Room',
      'Seat',
      'HouseNumExt',
      'Address Number Suffix',
      'Address Number Prefix',
      'Additional Location Information',
    ].some((k) => clean(a[k])) ||
    unit !== clean(a.Unit) ||
    (unit && !/^(?!0+$)[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (street !== line &&
      (!unit ||
        ![line + ' ' + unit, line + ' #' + unit, line + ' UNIT ' + unit, line + ' APT ' + unit].includes(
          street,
        ))) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^(?!00000|99999)\d{5}$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (clean(a.ZipCode) && clean(a.ZipCode) !== zip + ' - ' + city) ||
    [name, city, unit].some((x) =>
      /\b(UNKNOWN|UNASSIGNED|UNNAMED|UNK|NOT AVAILABLE|NONE|NULL|TBD|NO ADDRESS|NO SITUS|NA|VARIOUS|VACANT|MULTIPLE|UNIT|SUITE|APT|STE|PO BOX|UNINCORPORATED|ORANGE COUNTY)\b/.test(
        x,
      ),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: num,
    street_name: name,
    street_suffix_type: type[0] + type.slice(1).toLowerCase(),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Orange',
    country_code: 'US',
    state_code: 'NC',
    postal_code: zip,
    plus_four_postal_code: plus || null,
  }
}
function sale(p) {
  const raw = clean(p.DATESOLD)
  if (!raw) return null
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing full sale date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  // TAXSTAMPS and STAMPVALUE do not establish allocated consideration.
  return { ownership_transfer_date: date }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString,
    id = q?.searchText?.[0]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'pin' ||
    req.method !== 'GET' ||
    req.url !== url ||
    !valid(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v)) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { p, a, parcel, site } = record(JSON.parse(await readCapture('pin')), id)
  const loc = address(a),
    { x, y, spatialReference } = site.geometry
  if (
    spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -80 ||
    x > -78 ||
    y < 35 ||
    y > 37
  )
    throw Error('Unexpected location')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'link_' + ++seq, type, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', req)
  const count = Number(clean(p.BLDGCNT)),
    year = Number(clean(p.YEARBUILT)),
    area = Number(clean(p.SQFT)),
    legal = clean(p.LEGAL_DESC)
  const property = {
    parcel_identifier: p.PIN,
    property_type: count > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  // SQFT is unqualified building area. Do not classify it as heated or livable.
  if (count === 1 && Number.isFinite(area) && area >= 10) property.total_area = String(area)
  if (count > 0) property.build_status = 'Improved'
  if (count === 1 && Number.isInteger(year) && year > 1600 && year < 2100)
    property.property_structure_built_year = year

  if (clean(p.SUBDIVISION_NAME)) property.subdivision = clean(p.SUBDIVISION_NAME)
  if (clean(a.LBCSCode) === 'RESIDENTIAL BUILDINGS') property.property_usage_type = 'Residential'
  if (count === 1 && clean(a.LBCSDesc) === 'RES-SINGLE FAMILY') property.number_of_units = 1
  if (count === 1 && clean(a.LBCSDesc) === 'RES-TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  await put('property', property)
  await put('normalized_address', loc)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    longitude: x,
    latitude: y,
    lot: clean(a.LotNum) || /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BL|BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: /\bSEC ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    range: null,
    township: clean(p.TOWNSHIP_NAME) || null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Orange County GIS PIN ' + id,
    original_url:
      url +
      '?' +
      Object.entries(query(id))
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&'),
  })
  await link('property_has_file', 'property', 'file')
  const transfer = sale(p)
  if (transfer) {
    await put('sales_history', transfer)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  if (!transfer) throw invalidSourceRecord;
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
