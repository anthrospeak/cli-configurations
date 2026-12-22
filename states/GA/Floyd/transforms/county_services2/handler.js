// Rome-Floyd GIS, PRC June 2025. Only LOCATION is the property address.
const url =
  'https://services2.arcgis.com/nV67H1IJR8GS6SAA/arcgis/rest/services/PRC_20250630/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^[A-Z]\d{2}[A-Z]?\d{3}[A-Z0-9]{0,6}$/.test(id)
const key = (id) => id
const query = (id) => ({
  where: ["PARCEL_NO='" + key(id) + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnCentroid: ['true'],
  returnGeometry: ['true'],
  f: ['json'],
})
const missing =
  /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|UNLISTED|UNDISCLOSED|UNDEVELOPED|UNASSIGNABLE|UNK|UNDEFINED|UNDETERMINED|VACANT|PENDING|MULTIPLE|VARIOUS|NONE|NULL|NA|N A|NO (?:NAME|ADDRESS|STREET)|NOT (?:APPLICABLE|ASSIGNED|AVAILABLE|PROVIDED|KNOWN)|REDACTED|NONAME|NO SITUS|NO LOCATION|T\.B\.D|TBD|TBA|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trce Trl Vw Way Xing Pt Cv Bnd Run Walk Ext'.split(
    ' ',
  )
function address(raw, legal = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d*[A-Z]?) (?:#([A-Z0-9-]+) )?(.+?)(?: (?:#|UNIT |APT |STE |SUITE ) *([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /\b(?:P\.?\s*O\.? BOX|PRIVATE MAILBOX|GENERAL DELIVERY|N\/A)\b/.test(line)
  )
    throw Error('Missing or placeholder Floyd address')
  const unit = m[4] || m[2] || null
  const condo = /\bCONDOS?\b|\bCONDOMINIUMS?\b/.test(legal)
  const other = [...legal.matchAll(/\bUNIT\s*#?([A-Z0-9-]+)\b/g)]
  if (
    (m[2] && m[4] && m[2] !== m[4]) ||
    (unit && !/^(?!0+$)(?!APT$|UNIT$|STE$|SUITE$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (condo && !unit) ||
    other.some((x) => x[1] !== unit)
  )
    throw invalidSourceRecord;
  const words = m[3].split(' ')
  let number = m[1]
  // The assessor places single-letter house suffixes in NUMBER before the road name.
  if (words.length >= 3 && /^[A-Z]$/.test(words[0]) && !direction.test(words[0]))
    number += ' ' + words.shift()
  const pre = words.length >= 3 && direction.test(words[0]) ? words.shift() : null
  const post = words.length >= 3 && direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      LANE: 'Ln',
      DRIVE: 'Dr',
      STREET: 'St',
      HIGHWAY: 'Hwy',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      TRAIL: 'Trl',
      BOULEVARD: 'Blvd',
    }[last] || suffixes.find((t) => t.toUpperCase() === last)
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !suffix ||
    /^\d+\s+/.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|TRLR)[0-9]/.test(street) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:PO BOX|P O BOX|UNIT|LOT|BLDG|SUITE|STE|APT|TRLR|ROOM|FLOOR|RD|DR|AVE|LN|HWY|CT|CIR|WAY|PL|TRL)\b/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Floyd',
  }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -85.49 && x < -84.99 && y > 34.06 && y < 34.6
  )
}
function unpack(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const f = data.features[0],
    a = f.attributes
  if (
    !a ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    a.PARCEL_NO !== key(id) ||
    typeof a.LOCATION !== 'string' ||
    !point(f.centroid?.x, f.centroid?.y)
  )
    throw invalidSourceRecord;
  const legal = clean(a.LEGAL_DESC)
  const site = address(a.LOCATION, legal)
  // Each recorded transfer repeats the property card. Never collapse a different site or building into the first.
  const varying = new Set([
    'OBJECTID',
    'GRANTEE',
    'GRANTOR',
    'DEEDPAGE',
    'SALEDATE',
    'SALEPRICE',
    'REASON',
  ])
  const ids = new Set()
  for (const row of data.features) {
    const b = row.attributes
    if (
      !b ||
      !Number.isSafeInteger(b.OBJECTID) ||
      b.OBJECTID < 1 ||
      ids.has(b.OBJECTID) ||
      JSON.stringify(row.geometry) !== JSON.stringify(f.geometry) ||
      row.centroid?.x !== f.centroid.x ||
      row.centroid?.y !== f.centroid.y ||
      Object.keys({ ...a, ...b }).some((k) => !varying.has(k) && a[k] !== b[k])
    )
      throw invalidSourceRecord;
    ids.add(b.OBJECTID)
  }

  return { a, site, legal, centroid: f.centroid, rows: data.features.map((v) => v.attributes) }
}
function transfers(rows) {
  const history = [],
    byDeed = new Map()
  for (const row of rows) {
    const { SALEDATE: date, SALEPRICE: price } = row
    const deed = clean(row.DEEDPAGE)
    if (date == null && !price && !deed && !clean(row.GRANTEE) && !clean(row.GRANTOR)) continue
    if (
      !Number.isSafeInteger(date) ||
      date % 86400000 ||
      date === 0 ||
      date <= Date.UTC(1900, 0, 1) ||
      date > Date.UTC(2025, 5, 30) ||
      (price != null && (!Number.isSafeInteger(price) || price < 0)) ||
      (row.DEEDPAGE != null && typeof row.DEEDPAGE !== 'string')
    )
      throw invalidSourceRecord;
    const iso = new Date(date).toISOString().slice(0, 10)
    const t = { iso, price, deed, row }
    const usable = /^\d{10}$/.test(deed) && !/^0+$/.test(deed)
    if (usable) {
      const prev = byDeed.get(deed)
      if (
        prev &&
        (prev.iso !== iso ||
          prev.price !== price ||
          ['GRANTEE', 'GRANTOR'].some((k) => clean(prev.row[k]) !== clean(row[k])))
      )
        throw invalidSourceRecord;
      byDeed.set(deed, t)
    }
    // A count on this same layer checks for shared consideration without fetching other properties.
    if (price > 0) {
      const where =
        "(SALEDATE=DATE '" +
        iso +
        "' AND SALEPRICE=" +
        price +
        ')' +
        (usable ? " OR DEEDPAGE='" + deed + "'" : '')
      t.check = { where: [where], returnCountOnly: ['true'], f: ['json'] }
      t.name = 'price' + row.OBJECTID
    }
    history.push(t)
  }
  return history.sort((x, y) => y.row.SALEDATE - x.row.SALEDATE || y.row.OBJECTID - x.row.OBJECTID)
}
function coverage(d) {
  if (d.error || d.exceededTransferLimit || !Number.isSafeInteger(d.count) || d.count < 1)
    throw Error('Unverified Floyd consideration')
  return d.count
}
function valuations(a) {
  const years = Object.keys(a)
    .filter((k) => /^VALUE_\d{4}$/.test(k))
    .map((k) => Number(k.slice(6)))
    .sort((x, y) => y - x)
  if (years[0] !== 2025) throw invalidSourceRecord;
  const result = []
  for (const year of years) {
    const value = a['VALUE_' + year]
    if (value == null || value === 0) continue
    if (!Number.isSafeInteger(value) || value < 0 || year < 1900)
      throw invalidSourceRecord;
    const tax = {
      tax_year: year,
      property_market_value_amount: value,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Only the latest roll has a land/improvement split.
    if (year === 2025) {
      const parts = [a.LAND_VAL, a.IMP_VAL]
      if (parts.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0)))
        throw Error('Invalid current valuation components')
      if (parts.every((v) => v != null)) {
        if (a.LAND_VAL + a.IMP_VAL !== value) throw Error('Conflicting current appraisal')
        tax.property_land_amount = a.LAND_VAL
        tax.property_building_amount = a.IMP_VAL
      }
    }
    result.push(tax)
  }
  return result
}
async function mapPreparedRecord({ input, writeJson, writeRelationship, readCaptureBytes }) {
  const captures = input.captures.captures
  const selector = captures.find((c) => c.name === 'parcel')?.request?.multiValueQueryString
    ?.where?.[0]
  const id = /^PARCEL_NO='([A-Z0-9 ]+)'$/.exec(selector)?.[1].replace(' ', '')
  if (!valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const source = (name) => 'source_http_request_' + name
  const seen = new Set()
  async function read(name, want) {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      seen.has(name) ||
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.entries(want).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Floyd evidence ' + name)
    seen.add(name)
    await writeJson(source(name), req)
    if (input.capture_documents)
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function entity(type, record, index = '') {
    const name = type + index
    await writeJson(name, record)
    await link(type + '_has_source_http_request', name, source('parcel'))
    return name
  }
  const data = await read('parcel', query(id))
  const { a, site, legal, centroid, rows } = unpack(data, id)
  const condo = /\b(?:CONDOS?|CONDOMINIUMS?)\b/.test(legal)
  const property = {
    parcel_identifier: a.PARCEL_NO,
    property_type: condo ? 'Condominium' : 'LandParcel',
    property_legal_description_text: legal && !missing.test(legal) ? legal : null,
  }
  const plat = /^UNIT\s*#?[A-Z0-9-]+\s+([A-Z0-9 \x27-]+ CONDOS?)\s+PB\s*\d+-\d+$/.exec(legal)
  if (plat && !missing.test(plat[1])) property.subdivision = plat[1]
  const use = {
    A: 'Agricultural',
    V: 'Conservation',
    I: 'Industrial',
    R: 'Residential',
    C: 'Commercial',
    T: 'TransitionalProperty',
    U: 'Utility',
  }[clean(a.DIGCLASS)]
  if (use) property.property_usage_type = use
  const type = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADPLEX: '4Units',
    TOWNHOUSE: 'Townhouse',
    'MOBILE HOME': 'MobileHome',
    CONDOMINIUM: 'Condominium',
  }[clean(a.OCCUPANCY)]
  if (type && !condo) property.property_type = type
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (!Number.isSafeInteger(a.YR_BUILT) || a.YR_BUILT < 1600 || a.YR_BUILT > 2025)
      throw Error('Invalid construction year')
    property.property_structure_built_year = a.YR_BUILT
    if (type) property.build_status = 'Improved'
  }
  if (type && Number.isSafeInteger(a.HEATEDAREA) && a.HEATEDAREA >= 10)
    property.area_under_air = String(a.HEATEDAREA)

  await entity('property', property)
  await link('property_has_address', 'property', await entity('normalized_address', site))
  const loc = {
    longitude: centroid.x,
    latitude: centroid.y,
    lot: /^(?:LOT|LT)\s*(\d+[A-Z]?)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK)\s*([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
    township: null,
  }
  await link('property_has_location', 'property', await entity('location', loc))
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await link(
    'property_has_file',
    'property',
    await entity('file', { name: 'Rome-Floyd GIS PRC June 2025 ' + id, original_url }),
  )
  const annual = valuations(a)
  const district = clean(a.TAX_DIST)
  if (district && annual.length && !missing.test(district))
    await entity('tax_jurisdiction', {
      jurisdiction_name: district,
      jurisdiction_type:
        district === '02-COUNTY' ? 'County' : district === '01-CITY' ? 'Municipal' : null,
    })
  for (const tax of annual) {
    const name = await entity('tax', tax, '_' + tax.tax_year)
    await link('property_has_tax', 'property', name)
    if (tax.tax_year === 2025 && district && !missing.test(district))
      await link('tax_has_tax_jurisdiction', name, 'tax_jurisdiction')
    if (tax.tax_year === 2025 && /^S[1-9](?:L[0-9A-Z]+)?$/.test(clean(a.HOMEEXEMPT))) {
      const exemption = await entity('tax_exemption', {
        tax_year: tax.tax_year,
        exemption_type: 'Homestead',
      })
      if (district && !missing.test(district))
        await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', exemption)
    }
  }
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.PARCEL_NO }),
  )
  const rings = data.features[0].geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some((p) => !Array.isArray(p) || !point(...p)) ||
      ring[0].join() !== ring.at(-1).join() ||
      new Set(ring.map((p) => p.join())).size < 3
    )
      throw invalidSourceRecord;
  }
  // The geometry class cannot encode holes or multipart topology.
  if (rings.length === 1)
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', {
        polygon: rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
      }),
    )
  const acres = a.TOTALACRES
  if (acres != null && (!Number.isFinite(acres) || acres < 0)) throw Error('Invalid lot area')
  if (acres > 0) {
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
    lot.lot_size_acre = acres
    lot.lot_area_sqft = Math.round(acres * 43560)
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await link('property_has_lot', 'property', await entity('lot', lot))
  }
  const structure = {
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
  const story = /^(\d+(?:\.\d+)?) STOR(?:Y|IES)$/.exec(clean(a.STHT_CODE))
  if (story && Number(story[1]) > 0) structure.number_of_stories = Number(story[1])
  structure.exterior_wall_material_primary =
    {
      'BRICK VENEER': 'Brick',
      BRICK: 'Brick',
      'METAL ON STEEL': 'Metal Siding',
      'VINYL SIDING': 'Vinyl Siding',
      'CEDAR LAP SIDING': 'Wood Siding',
      'WOOD SIDING': 'Wood Siding',
      STUCCO: 'Stucco',
      'CONCRETE BLOCK': 'Concrete Block',
    }[clean(a.EXT_WALLS)] || null
  structure.interior_wall_surface_material_primary =
    { DRYWALL: 'Drywall', SHEETROCK: 'Drywall', PLASTER: 'Plaster' }[clean(a.INT_WALL)] || null
  structure.ceiling_surface_material =
    { SHEETROCK: 'Drywall', DRYWALL: 'Drywall', PLASTER: 'Plaster' }[clean(a.INT_CEIL)] || null
  structure.flooring_material_primary =
    {
      'CARPET & UNDERLAY': 'Carpet',
      CARPET: 'Carpet',
      'CERAMIC TILE': 'Ceramic Tile',
      LAMINATE: 'Laminate',
      LINOLEUM: 'Linoleum',
    }[clean(a.FLOOR_FIN)] || null
  structure.roof_design_type =
    {
      'HIP-GABLE': 'Combination',
      HIP: 'Hip',
      GABLE: 'Gable',
      FLAT: 'Flat',
      GAMBREL: 'Gambrel',
      SHED: 'Shed',
    }[clean(a.ROOF_SHAPE)] || null
  structure.roof_material_type =
    {
      'ENAMEL MET SHINGLES': 'Metal',
      'SHINGLES, ASPHALT': 'Shingle',
      'WOOD SHAKES': 'Wood',
      METAL: 'Metal',
    }[clean(a.ROOFING)] || null
  if (clean(a.ROOFING) === 'WOOD SHAKES') structure.roof_covering_material = 'Wood Shake'
  if (clean(a.DB_DESC) === 'NONE' && clean(a.DB_FIN) === 'NONE' && type) {
    structure.finished_basement_area = 0
    structure.unfinished_basement_area = 0
  }
  structure.foundation_type =
    {
      'SLAB ON GRADE': 'Slab on Grade',
      'CRAWL SPACE': 'Crawl Space',
      'PIER AND BEAM': 'Pier and Beam',
    }[clean(a.FOUNDATION)] ||
    { 'FULL BASEMENT': 'Full Basement', 'PARTIAL BASEMENT': 'Partial Basement' }[
      clean(a.DB_DESC)
    ] ||
    null
  if (Object.values(structure).some((v) => v != null))
    await link('property_has_structure', 'property', await entity('structure', structure))
  // Counts alone cannot supply the mandatory layout finish and exterior flags.
  const utility = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  if (clean(a.HEAT) === 'H & A.C. WITH DUCT') {
    utility.cooling_system_type = 'CentralAir'
    utility.heating_system_type = 'Central'
  } else if (clean(a.HEAT) === 'GRAVITY NO DUCT') utility.heating_system_type = 'Ductless'
  if (utility.heating_system_type)
    await link('property_has_utility', 'property', await entity('utility', utility))
  function parties(raw) {
    const line = clean(raw)
    if (
      !line ||
      missing.test(line) ||
      /\b(?:TRUST|TRUSTEE|ESTATE|EST|ET AL|ETAL|HEIRS|ATTN|C\/O|TR|EXECUTOR|AGENT|GUARDIAN|LIFE|TRS|DBA)\b/.test(
        line,
      )
    )
      return []
    if (/\b(?:LLC|INC|CORPORATION|LTD|CORP|COMPANY|LLP|LP)\.?$/.test(line) && !/[&/]/.test(line))
      return [['company', { name: line, sunbiz_document_number: null }]]
    if (
      /\b(?:LLC|INC|CORP|AND|ASSOCIATION|HOLDINGS|GROUP|CHURCH|CITY|BANK|STATE|COUNTY|COMPANY|CO|GOVERNMENT|PROPERTIES|INVESTMENTS|SECRETARY|AUTHORITY|ENTERPRISES|BOARD|SCHOOL|LTD|PARTNERS|REALTY|FOUNDATION|FINANCIAL|DEPARTMENT|SERVICES|INDUSTRIES|LP|USA|UNITED|HOMES|LAND|DR|MR|MRS)\b/.test(
        line,
      )
    )
      return []
    const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase())
    const result = []
    let surname
    for (const [i, part] of line.split(' & ').entries()) {
      const tokens = part.replace(/\./g, '').split(' ')
      const suffix = /^(?:JR|SR|II|III|IV)$/.test(tokens.at(-1)) ? tokens.pop() : null
      if (i === 0) surname = tokens.shift()
      else if (tokens.at(-1) === surname) tokens.pop()
      else if (tokens[0] === surname) tokens.shift()
      else return []
      if (
        !/^[A-Z][A-Z'-]+$/.test(surname) ||
        tokens.length < 1 ||
        tokens.length > 2 ||
        tokens.some((x) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(x))
      )
        return []
      result.push([
        'person',
        {
          last_name: title(surname),
          first_name: title(tokens[0]),
          middle_name: tokens[1] ? title(tokens[1]) : null,
          prefix_name: null,
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix,
          birth_date: null,
          veteran_status: null,
          us_citizenship_status: null,
        },
      ])
    }
    return result
  }
  function mailing() {
    const lines = [a.ADDRESS1, a.ADDRESS2, a.ADDRESS3].map(clean).filter(Boolean)
    const city = clean(a.CITY),
      state = clean(a.STATE),
      zip = clean(a.ZIP).replace(/^(\d{5})-(\d{4})$/, '$1$2')
    if (
      lines.length !== 1 ||
      !/^[A-Z][A-Z '-]+$/.test(city) ||
      missing.test(city) ||
      !/^[A-Z]{2}$/.test(state) ||
      !/^(?!00000)\d{5}(?:\d{4})?$/.test(zip)
    )
      return null
    try {
      const line = lines[0].replace(
        /^(\d+) (EAST|WEST|NORTH|SOUTH) (?=\d+(?:ST|ND|RD|TH) )/,
        (_, num, dir) => num + ' ' + dir[0] + ' ',
      )
      const addr = address(line)
      delete addr.county_name
      return {
        ...addr,
        city_name: city,
        state_code: state,
        postal_code: zip.slice(0, 5),
        plus_four_postal_code: zip.slice(5) || null,
      }
    } catch {
      return null
    }
  }
  const owners = parties(a.OWNERNAME),
    mail = mailing()
  if (mail && owners.length) await entity('normalized_address', mail, '_mail')
  for (const [i, [kind, fields]] of owners.entries()) {
    const owner = await entity(kind, fields, '_owner_' + i)
    await link(kind + '_has_property', owner, 'property')
    if (mail) await link(kind + '_has_mailing_address', owner, 'normalized_address_mail')
  }
  const history = transfers(rows)

  for (const t of history) {
    const facts = { ownership_transfer_date: t.iso }
    if (t.check) {
      const n = coverage(await read(t.name, t.check))
      if (
        n === 1 &&
        !/\b(?:MULTI(?:PLE)?[- ]?PARCELS?|PACKAGE|BULK|ASSEMBLAGE|OTHER PARCELS?|COMBINED SALE|\d+ PARCELS)\b/.test(
          legal,
        ) &&
        !history.some((x) => x.iso === t.iso && x.price > 0 && x.price !== t.price)
      )
        facts.purchase_price_amount = t.price
    }
    const ref = '_' + t.row.OBJECTID
    const sale = await entity('sales_history', facts, ref)
    await link('property_has_sales_history', 'property', sale)
    if (t.check) await link('sales_history_has_source_http_request', sale, source(t.name))
    // Keep the two padded DBF columns as strings. Older unpadded encodings are ambiguous.
    const parts = /^(0\d{4})(0\d{4})$/.exec(t.deed)
    if (parts && Number(parts[1]) && Number(parts[2])) {
      const deed = await entity('deed', { book: parts[1], page: parts[2] }, ref)
      await link('sales_history_has_deed', sale, deed)
    }
    // The sale relationship has no seller role. Only link unambiguous grantees.
    for (const [i, [kind, fields]] of parties(t.row.GRANTEE).entries()) {
      const party = await entity(kind, fields, ref + '_' + i)
      await link('sales_history_has_' + kind, sale, party)
    }
  }
  if (seen.size !== captures.length) throw invalidSourceRecord;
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
