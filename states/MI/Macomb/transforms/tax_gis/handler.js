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
function boundary(data, feature) {
  const rings = feature.geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    !Array.isArray(rings[0])
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
  if (!area) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures.find((c) => c.name === 'parcel')?.request
  const id = /^TAX_ID='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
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
  const { a, address, location, ring } = result
  if (captures.length !== 1) throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Michigan Treasury real property classes distinguish use from improvement status.
  const cls = String(a.PROP_CLASS)
  if (/^[1-4]0[1237]$/.test(cls))
    property.property_usage_type = ['Agricultural', 'Commercial', 'Industrial', 'Residential'][
      Number(cls[0]) - 1
    ]
  if (/^[1-6]01$/.test(cls)) property.build_status = 'Improved'
  if (/^[1-6]02$/.test(cls)) property.build_status = 'VacantLand'
  if (clean(a.ZONING_CODE) && !bad.test(clean(a.ZONING_CODE))) property.zoning = a.ZONING_CODE.trim()
  const buildings = [a.NUM_RES_BLDGS, a.NUM_C_I_BLDGS, a.NUM_AG_BLDGS]
  if (buildings.every((v) => Number.isInteger(v) && v >= 0)) {
    const count = buildings.reduce((n, v) => n + v, 0)
    if (count > 0 && property.build_status === 'VacantLand')
      throw Error('Vacant class conflicts with buildings')
    if (count === 1) {
      const year = a.NUM_RES_BLDGS === 1 ? a.RES_YEAR_BLT : a.NUM_C_I_BLDGS === 1 ? a.C_I_YEAR_BLT : null
      if (year) {
        if (!Number.isInteger(year) || year < 1700 || year > 2023)
          throw invalidSourceRecord;
        property.property_structure_built_year = year
      }
    }
  }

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
  await emit(
    'file',
    { name: 'Macomb County March Board of Review 2023' + ' ' + id, original_url },
    'file',
  )
  await emit('tax', assessment(a), 'tax')
  const school = clean(a.SCHOOL_NAME)
  if (school && !bad.test(school)) {
    const code = a.SCHOOL_CODE == null ? null : String(a.SCHOOL_CODE)
    if (code != null && !/^\d{5}$/.test(code)) throw Error('Invalid school district code')
    await emit('tax_authority', {
      authority_name: school,
      authority_account_identifier: code,
      authority_category: 'School District',
    })
    await link('property_has_tax_authority', 'property', 'tax_authority')
    await link('tax_has_authority', 'tax', 'tax_authority')
  }
  await link('tax_has_file', 'tax', 'file')
  if (a.MayPRE_0 > 0) {
    await emit('tax_exemption', { tax_year: 2023, exemption_type: 'Homestead' })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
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
  // The later transfer snapshot is consumed only by the sales transform.
  const captures = archive.captures.filter(item => item.name !== 'other')
  const input = { ...context.input, captures: { ...archive, captures } }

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
