const url =
  'https://gis.macombgov.org/arcgis1/rest/services/March_Board_of_Review_Data/MBOR_Parcels_2023/MapServer/0/query'
const fields =
  'PIN,TAX_ID,BSA_ID,PARCEL_NUM,ADDRESS,PROP_ADDRESS,PROP_CITY_STATE_ZIP,CVT_NAME,PROP_CLASS,ZONING_CODE,NUM_RES_BLDGS,NUM_C_I_BLDGS,NUM_AG_BLDGS,RES_YEAR_BLT,C_I_YEAR_BLT,RES_BLDG_SQ_FT,cib_floorarea,LAND_VAL,landivalue,RES_BLDG_VAL,C_I_BLDG_VAL,TOT_AG_BLDG_VAL,TOTAL_TCV,CURR_MBOR_SEV,CURR_MBOR_TV,MayPRE_0,TAX_STATUS,SCHOOL_NAME,SCHOOL_CODE,LAST_SALE_DATE,lastAdjustedSalePrice,OWNER_NAME,land_front_0,land_depth_0,totalacres,RES_BLDG_STYLE,GIS_AcresCalc,Shape_STAr'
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
    throw Error('Conflicting or invalid unit')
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
    throw Error('Unresolved street or unit')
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
function boundary(data, feature) {
  const rings = feature.geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    !Array.isArray(rings[0])
  )
    throw Error('Expected one Macomb polygon')
  const ring = rings[0]
  if (
    ring.length < 4 ||
    ring.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -83.12 ||
        p[0] > -82.66 ||
        p[1] < 42.43 ||
        p[1] > 42.92,
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw Error('Invalid WGS84 boundary')
  // Shift the origin to preserve precision on small parcels.
  const [lon, lat] = ring[0]
  let area = 0,
    x = 0,
    y = 0
  for (let i = 1; i < ring.length; i++) {
    const x0 = ring[i - 1][0] - lon,
      y0 = ring[i - 1][1] - lat,
      x1 = ring[i][0] - lon,
      y1 = ring[i][1] - lat
    const cross = x0 * y1 - x1 * y0
    area += cross
    x += (x0 + x1) * cross
    y += (y0 + y1) * cross
  }
  if (!area) throw Error('Degenerate boundary')
  return {
    ring,
    location: {
      longitude: lon + x / (3 * area),
      latitude: lat + y / (3 * area),
      township: null,
      range: null,
      section: null,
      block: null,
    },
  }
}
function valid(id) {
  return typeof id === 'string' && /^(?:0[1-9]|1[0-9])-\d{2}-\d{3}-\d{3}$/.test(id)
}
function query(id) {
  return {
    where: ["TAX_ID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.TAX_ID !== id ||
    a.PIN !== id ||
    a.PARCEL_NUM !== a.BSA_ID ||
    typeof a.BSA_ID !== 'string' ||
    !/^\d\d-/.test(a.BSA_ID) ||
    a.BSA_ID.slice(3) !== id
  )
    throw Error('Expected one matching Macomb parcel')
  const address = site(a.ADDRESS, a.PROP_ADDRESS, a.PROP_CITY_STATE_ZIP, a.CVT_NAME)
  if (
    !clean(a.CVT_NAME) ||
    (/ VACANT$/.test(clean(a.PROP_ADDRESS)) && /^[1-6]01$/.test(String(a.PROP_CLASS)))
  )
    throw Error('Missing community or conflicting property class')
  const shape = boundary(data, feature)
  return { a, address, ...shape }
}
// The 2023 MBOR service explicitly identifies the post-review 2023 assessment roll.
// State equalized value, taxable value and true cash value are distinct.
function assessment(a) {
  const components = [a.RES_BLDG_VAL, a.C_I_BLDG_VAL, a.TOT_AG_BLDG_VAL]
  for (const v of [a.CURR_MBOR_SEV, a.CURR_MBOR_TV, a.TOTAL_TCV, a.LAND_VAL, ...components]) {
    if (v != null && (!Number.isFinite(v) || v < 0)) throw Error('Invalid assessment amount')
  }
  if (!(a.CURR_MBOR_SEV > 0) || a.CURR_MBOR_TV == null || a.CURR_MBOR_TV > a.CURR_MBOR_SEV)
    throw Error('Missing or conflicting MBOR assessment')
  const tax = {
    tax_year: 2023,
    property_assessed_value_amount: a.CURR_MBOR_SEV,
    property_taxable_value_amount: a.CURR_MBOR_TV,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (a.TOTAL_TCV > 0) tax.property_market_value_amount = a.TOTAL_TCV
  if (a.LAND_VAL > 0) tax.property_land_amount = a.LAND_VAL
  if (components.every(Number.isFinite)) {
    const sum = components.reduce((n, v) => n + v, 0)
    if (sum > 0 || /^[1-6]02$/.test(String(a.PROP_CLASS))) tax.property_building_amount = sum
  }
  if (a.MayPRE_0 != null && (!Number.isFinite(a.MayPRE_0) || a.MayPRE_0 < 0 || a.MayPRE_0 > 100))
    throw Error('Invalid PRE percentage')
  return tax
}
function date(value) {
  if (value == null || value === '') return null
  const m = typeof value === 'string' && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) throw Error('Invalid last sale date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    iso < '1800-01-01' ||
    iso > '2024-12-31' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw Error('Invalid sale date')
  return iso
}
// Only the dated transfer is used from this layer. Its service description
// differs from the layer name about the tax year.
const nextUrl =
  'https://gis.macombgov.org/arcgis1/rest/services/March_Board_of_Review_Data/MBOR_PARCELS_2024/MapServer/0/query'
function later(id) {
  return {
    where: ["TAX_ID='" + id + "'"],
    outFields: [
      'PIN,TAX_ID,BSA_ID,pnum,ADDRESS,propstreetcombined,propertyCityStateZip,CVT_NAME,lastSaleDate,lastAdjustedSalePrice',
    ],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id as a Macomb parcel string is accepted')
  const id = input.parcel_id
  async function get(name, url, multiValueQueryString) {
    const request = { url, method: 'GET', multiValueQueryString }
    let reply = await tools.http.request(request)
    // The public MapServer intermittently returns an ArcGIS layer error in a 200 response.
    for (let n = 0; n < 3 && reply.status === 200 && reply.json().error?.code === 404; n++)
      reply = await tools.http.request(request)
    if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
    await tools.capture.save(name, reply)
    return reply.json()
  }
  const result = parcel(await get('parcel', url, query(id)), id)
  assessment(result.a)
  date(result.a.LAST_SALE_DATE)
  // Keep the second year's response intact for the sales mapper. Parcel,
  // address and date agreement are checked offline by that consumer.
  await get('other', nextUrl, later(id))
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
