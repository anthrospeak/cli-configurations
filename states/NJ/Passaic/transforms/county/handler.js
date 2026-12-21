// NJ Office of Information Technology, Office of GIS (NJOGIS), Passaic County
// and NJ Division of Taxation. Parcel/MOD-IV composite for reference, not survey use.
const layer =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0'
const url = layer + '/query'
const roll = { method: 'GET', url: layer + '/metadata' }
// PROP_LOC is situs. All ZIP and postal fields describe the owner.
// The composite cannot establish parcel allocation of deed consideration.
const fields =
  'PAMS_PIN,GIS_PIN,PIN_NODUP,PCL_MUN,CD_CODE,PCLBLOCK,PCLLOT,PCLQCODE,COUNTY,MUN_NAME,PROP_LOC,PROP_CLASS,YR_CONSTR,DWELL,COMM_DWELL,BLDG_DESC,LAND_DESC,CALC_ACRE,LAND_VAL,IMPRVT_VAL,NET_VALUE,LAST_YR_TX,DEED_DATE,DEED_BOOK,DEED_PAGE'
function request(id) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      where: ["COUNTY='PASSAIC' AND PAMS_PIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
const valid = (id) =>
  typeof id === 'string' &&
  id.trim() === id &&
  /^16(?:0[1-9]|1[0-6])_[A-Z0-9](?:[A-Z0-9. -]{0,8}[A-Z0-9.-])?_[A-Z0-9](?:[A-Z0-9. -]{0,8}[A-Z0-9.-])?(?:_[A-Z0-9-]{1,11})?$/.test(
    id,
  )
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  const [district, block, lot, qualifier = ''] = id.split('_')
  return (
    a?.COUNTY === 'PASSAIC' &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    a.PAMS_PIN === id &&
    a.GIS_PIN === id &&
    a.PIN_NODUP === id &&
    a.PCL_MUN === district &&
    a.CD_CODE === district &&
    a.PCLBLOCK === block &&
    a.PCLLOT === lot &&
    (a.PCLQCODE == null || typeof a.PCLQCODE === 'string') &&
    (a.PCLQCODE ?? '').trim() === qualifier
  )
}

const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '')
const suffixes =
  'Pike Ave Blvd Cir Ct Dr Ext Grv Hl Hwy Ln Loop Park Path Pkwy Pl Rd Rdg Run Sq St Ter Tpke Trl Way Xing Cres Cmn Cv Pt Walk Gln Hts Vw Lndg'.split(
    ' ',
  )
const aliases = {
  AVENUE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TURNPIKE: 'Tpke',
  TRAIL: 'Trl',
}
const placeholder =
  /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|NOT ASSIGNED|N A|NA|VACANT|MULTIPLE|VARIOUS|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|TEST|UNDEFINED|UNK|TBA|UNNUMBERED|REDACTED|MISSING|BLOCK|UNDEVELOPED|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
function address(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) return null
  const line = clean(raw).replace(/\.(?= |$)/g, '')
  if (placeholder.test(line) || /\d\.\d/.test(raw)) return null
  const marker = / (?:U-|# ?|(?:UNIT|SUITE|STE|APT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const unit = marker.exec(line)?.[1] ?? null
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^0+$/.test(unit) ||
    (unit && /^(UNIT|STE|APT|SUITE|BLDG|BOX)$/.test(unit))
  )
    return null
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  // Allow AVENUE followed by a letter as a complete street name.
  // Keep the printed order and leave the suffix empty.
  const named = /^(?:AVENUE [A-Z]|BROADWAY)$/.test(words.join(' '))
  const type = named ? null : words.pop()
  const suffix = named ? null : aliases[type] || suffixes.find((s) => s.toUpperCase() === type)
  const name = words.join(' ')
  if (
    (!named && !suffix) ||
    /\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|BLVD|DR|CT|LN|WAY)\s+\d/.test(name) ||
    (!/[A-Z]/.test(name) && !/^[1-9]\d*$/.test(name)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|APARTMENT|LOT|STE|SUITE|BLDG|BOX|PO|TRLR|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    return null
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Passaic',
    state_code: 'NJ',
    country_code: 'US',
  }
}
function matches(actual, expected, sourceUrl) {
  if (
    !actual ||
    actual.method !== 'GET' ||
    actual.url !== url ||
    Object.keys(actual).length !== 3
  )
    return false
  const q = actual.multiValueQueryString,
    v = expected.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(v).length ||
    !Object.keys(v).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[k][0])
  )
    return false
  const encoded = Object.entries(q)
    .map(
      ([k, [value]]) =>
        k +
        '=' +
        encodeURIComponent(value)
          .replace(/[!~'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
          .replace(/%20/g, '+'),
    )
    .join('&')
  return sourceUrl === url + '?' + encoded
}

// The parcel publication date and the MOD-IV roll are independent.
// Cross-check the ground condition period and latest tax join, including
// the next-year extraction cycle described in the LAST_YR_TX dictionary.
function rollYear(xml) {
  const periods = [
    ...xml.matchAll(
      /<dataExt>\s*<exDesc>mod-iv ground condition<\/exDesc>([\s\S]*?)<\/dataExt>/gi,
    ),
  ]
  if (
    periods.length !== 1 ||
    !xml.includes(
      '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
    ) ||
    !xml.includes(
      '<attrdef>LAST YEAR TAX: Net amount of tax for the year prior to the publication year',
    )
  )
    return null
  const year = periods[0][1].match(
    /<tmBegin>(20\d\d)-01-01T00:00:00<\/tmBegin>\s*<tmEnd>\1-12-31T00:00:00<\/tmEnd>/,
  )?.[1]
  const join = [
    ...xml.matchAll(
      /join to the MOD-IV data for the (20\d\d) tax year\.[^<]*<\/stepDesc>\s*<stepDateTm>(20\d\d)-/g,
    ),
  ].at(-1)
  return year && join && year === join[1] && +join[2] === +year + 1 ? +year : null
}

// MOD-IV encodes the latest deed as YYMMDD. Interpret it within
// the 100 years ending with the roll year, never relative to run time.
function transfer(a, year) {
  const fields = [a.DEED_DATE, a.DEED_BOOK, a.DEED_PAGE]
  if (fields.every((v) => v == null || (typeof v === 'string' && !v.trim()))) return null
  if (!fields.every((v) => typeof v === 'string' && /^[0-9A-Z]+$/.test(v) && !/^0+$/.test(v)))
    return false
  const m = /^(\d\d)(\d\d)(\d\d)$/.exec(a.DEED_DATE)
  if (!m || a.DEED_BOOK.length > 5 || a.DEED_PAGE.length > 5) return false
  const yyyy = (+m[1] <= year % 100 ? 2000 : 1900) + Number(m[1])
  const date = yyyy + '-' + m[2] + '-' + m[3]
  if (
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date === '1970-01-01'
  )
    return false
  return { ownership_transfer_date: date }
}

function assessment(a, year) {
  const { LAND_VAL: land, IMPRVT_VAL: building, NET_VALUE: net, LAST_YR_TX: amount } = a
  if ([land, building, net, amount].every((v) => v == null)) return null
  const total = land + building
  if (
    ![land, building, net, total].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    net > total ||
    !clean(a.PROP_CLASS)
  )
    return false
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: total,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Class 15 may retain assessed values on the exempt list.
  if (!/^15/.test(a.PROP_CLASS)) {
    tax.property_taxable_value_amount = net
    tax.property_exemption_amount = total - net
  }
  if (amount != null) {
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001
    )
      return false
    tax.yearly_tax_amount = amount
  }
  return tax
}

function lot(a) {
  // Only rectangular descriptions support a product. The schema requires
  // whole feet and square feet, so never round a fractional dimension.
  const size = clean(a.LAND_DESC).match(
    /^([1-9]\d{0,4}(?:\.\d{1,2})?)\s*X\s*([1-9]\d{0,4}(?:\.\d{1,2})?)$/,
  )
  const length = size ? +size[1] : null,
    width = size ? +size[2] : null
  const sq = size ? (Math.round(length * 100) * Math.round(width * 100)) / 10000 : null
  const acres = a.CALC_ACRE
  if (acres != null && (!Number.isFinite(acres) || acres < 0)) return false
  if (sq && acres && Math.abs(sq / 43560 - acres) > 0.0001) return false
  if (!sq && !acres) return null
  const area = acres || sq / 43560
  return {
    lot_size_acre: area,
    lot_area_sqft: Number.isInteger(sq) ? sq : null,
    lot_type: area > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_length_feet: Number.isInteger(length) ? length : null,
    lot_width_feet: Number.isInteger(width) ? width : null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  }
}

// Require an explicit S for stories. In spaced descriptions lacking S,
// only an unambiguous exterior code in the material position is usable.
// Frame (F) does not identify the cladding or framing material.
function structure(desc) {
  const code = clean(desc)
  const full =
    /^([1-9]\d?(?:\.5)?)S(?:[ -]?(AL|CB|RC|SS|ST|B|F|M|S|W))?(?:-?([ACLDERSTWXZ]))?(?:[ -]?\d+[AU]?G)?$/.exec(
      code,
    )
  const spaced = /^[1-9]\d?(?:\.5)? (AL|CB|B|S)(?:\d+[AU]?G)?$/.exec(code)
  if (!full && !spaced) return null
  const material = full ? full[2] : spaced[1]
  const building = {
    number_of_stories: full ? +full[1] : null,
    architectural_style_type: null,
    attachment_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
  }
  building.exterior_wall_material_primary =
    { AL: 'Metal Siding', B: 'Brick', CB: 'Concrete Block', S: 'Stucco' }[material] ?? null
  building.architectural_style_type =
    { L: 'Colonial', D: 'Colonial', E: 'Tudor', R: 'Ranch' }[full?.[3]] ?? null
  return building
}

// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null
  const polygons = []
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -74.6 ||
          p[0] > -74.0 ||
          p[1] < 40.75 ||
          p[1] > 41.25,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null
    let area = 0
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1])
    if (area <= 0) return null
    polygons.push(ring.map(([longitude, latitude]) => ({ longitude, latitude })))
  }
  return polygons
}

export async function handler({
  input,
  readCapture,
  map,
  writeJson,
  writeRelationship,
  block,
  skip,
  retry,
  reject,
}) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const [parcel, metadata] = archive.captures
  if (
    archive.captures.length !== 2 ||
    parcel?.name !== 'parcel' ||
    parcel.type !== 'json' ||
    metadata?.name !== 'roll' ||
    metadata.type !== 'xml' ||
    parcel.path !== 'captures/parcel.json' ||
    metadata.path !== 'captures/roll.xml'
  )
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.parcel || !input.capture_documents.roll)
    return block('EMBED_CAPTURES_REQUIRED')
  const mr = metadata.request
  if (mr?.method !== roll.method || mr.url !== roll.url || Object.keys(mr).length !== 2)
    return reject('WRONG_METADATA_REQUEST')
  const raw = await readCapture('parcel')
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const feature = data?.features?.[0],
    a = feature?.attributes,
    id = a?.PAMS_PIN
  if (
    !exact(data, id) ||
    !matches(parcel.request, request(id), archive.sourceUrl) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    return reject('PARCEL_CONFLICT')
  const year = rollYear(await readCapture('roll'))
  if (!year) return reject('INCONSISTENT_ROLL')
  if (a.PROP_LOC == null || a.PROP_LOC === '') return skip('NO_SITUS')
  const site = address(a.PROP_LOC)
  const municipality = clean(a.MUN_NAME)
  if (!site || !/^[A-Z][A-Z .'-]+$/.test(municipality) || placeholder.test(municipality))
    return reject('INVALID_SITUS')
  if (/^C/.test((a.PCLQCODE ?? '').trim()) && !site.unit_identifier) return skip('NO_CONDO_UNIT')
  site.municipality_name = municipality
  const { x, y } = feature.centroid ?? {}
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -74.6 ||
    x >= -74.0 ||
    y <= 40.75 ||
    y >= 41.25
  )
    return reject('INVALID_CENTROID')
  const property = {
    parcel_identifier: id,
    property_type:
      site.unit_identifier && /^C/.test((a.PCLQCODE ?? '').trim()) ? 'Unit' : 'LandParcel',
    property_legal_description_text: null,
  }
  if (
    typeof a.PROP_CLASS !== 'string' ||
    !/^(?:[12]|3[AB]|4[ABC]|5[AB]|6[AB]|15[A-F])$/.test(a.PROP_CLASS)
  )
    return reject('INVALID_PROPERTY_CLASS')
  if (/^6[AB]$/.test(a.PROP_CLASS)) return skip('PERSONAL_PROPERTY')
  const usage = {
    2: 'Residential',
    '3A': 'Agricultural',
    '3B': 'Agricultural',
    '4A': 'Commercial',
    '4B': 'Industrial',
    '4C': 'Residential',
    '5A': 'Railroad',
    '5B': 'Railroad',
    '15A': 'PublicSchool',
    '15E': 'MortuaryCemetery',
  }[a.PROP_CLASS]
  if (usage) property.property_usage_type = usage
  if (a.PROP_CLASS === '1') {
    if (a.YR_CONSTR || a.IMPRVT_VAL || a.DWELL || a.COMM_DWELL) return reject('VACANCY_CONFLICT')
    property.build_status = 'VacantLand'
  }
  const built = a.YR_CONSTR
  if (built != null && built !== 0) {
    if (!Number.isInteger(built) || built < 1600 || built > year + 1)
      return reject('INVALID_BUILD_YEAR')
    property.property_structure_built_year = built
    if (a.PROP_CLASS === '2') property.build_status = 'Improved'
  }
  if ([a.DWELL, a.COMM_DWELL].some((n) => n != null && (!Number.isSafeInteger(n) || n < 0)))
    return reject('INVALID_UNIT_COUNT')
  const units = (a.DWELL ?? 0) + (a.COMM_DWELL ?? 0)
  if (!Number.isSafeInteger(units)) return reject('INVALID_UNIT_COUNT')
  if (units > 0) property.number_of_units = units
  if (['4A', '4B'].includes(a.PROP_CLASS) && a.IMPRVT_VAL > 0 && clean(a.BLDG_DESC))
    property.build_status = 'Improved'
  const location = {
    township: null,
    section: null,
    range: null,
    block: a.PCLBLOCK,
    lot: a.PCLLOT,
    latitude: y,
    longitude: x,
  }
  const tax = assessment(a, year)
  if (tax === false) return reject('INVALID_ASSESSMENT')
  const sale = transfer(a, year)
  if (sale === false) return reject('INVALID_DEED')
  const polygons = boundaries(data)
  if (!polygons) return reject('INVALID_OR_UNSUPPORTED_GEOMETRY')
  const dimensions = lot(a)
  if (dimensions === false) return reject('CONFLICTING_AREA')
  const building = structure(a.BLDG_DESC)

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  for (const c of archive.captures) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function entity(type, value, trace = {}, key = type) {
    for (const [field, attr] of Object.entries(trace))
      if (value[field] != null)
        map('parcel', ['features', 0, 'attributes', attr], { entity: key, field })
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
    if (type === 'tax' || type === 'sales_history')
      await link(type + '_has_source_http_request', key, 'source_http_request_roll')
    if (!['property', 'geometry', 'deed'].includes(type))
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }
  await entity('property', property, {
    parcel_identifier: 'PAMS_PIN',
    property_usage_type: 'PROP_CLASS',
    property_structure_built_year: 'YR_CONSTR',
    number_of_units: a.DWELL ? 'DWELL' : 'COMM_DWELL',
  })
  for (const [field, k] of [
    ['latitude', 'y'],
    ['longitude', 'x'],
  ])
    map('parcel', ['features', 0, 'centroid', k], { entity: 'location', field })
  await entity('location', location, { block: 'PCLBLOCK', lot: 'PCLLOT' })
  const trace = {
    municipality_name: 'MUN_NAME',
    county_name: 'COUNTY',
    unit_identifier: 'PROP_LOC',
  }
  for (const field of Object.keys(site))
    if (field.startsWith('street_')) trace[field] = 'PROP_LOC'
  await entity('normalized_address', site, trace)
  await entity('file', {
    name: 'NJOGIS Passaic MOD-IV parcel ' + id,
    original_url: archive.sourceUrl,
  })
  if (tax) {
    await entity('tax', tax, {
      property_land_amount: 'LAND_VAL',
      property_building_amount: 'IMPRVT_VAL',
      property_taxable_value_amount: 'NET_VALUE',
      yearly_tax_amount: 'LAST_YR_TX',
    })
  }
  if (sale) {
    await entity('sales_history', sale, { ownership_transfer_date: 'DEED_DATE' })
    await entity(
      'deed',
      { book: a.DEED_BOOK, page: a.DEED_PAGE },
      { book: 'DEED_BOOK', page: 'DEED_PAGE' },
    )
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  await entity('parcel', { parcel_identifier: id }, { parcel_identifier: 'PAMS_PIN' })
  for (const [i, polygon] of polygons.entries()) {
    const key = 'geometry_' + i
    map('parcel', ['features', 0, 'geometry', 'rings', i], { entity: key, field: 'polygon' })
    await entity('geometry', { polygon }, {}, key)
    await link('parcel_has_geometry', 'parcel', key)
  }
  if (dimensions)
    await entity('lot', dimensions, {
      lot_size_acre: a.CALC_ACRE ? 'CALC_ACRE' : 'LAND_DESC',
      lot_length_feet: 'LAND_DESC',
      lot_width_feet: 'LAND_DESC',
      lot_area_sqft: 'LAND_DESC',
    })
  if (building)
    await entity('structure', building, {
      number_of_stories: 'BLDG_DESC',
      architectural_style_type: 'BLDG_DESC',
      exterior_wall_material_primary: 'BLDG_DESC',
    })
}
