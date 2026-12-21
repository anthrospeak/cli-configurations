const layer =
  'https://services2.arcgis.com/0lW6bjFI0RIjy5uB/arcgis/rest/services/Wilson_Parcels/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelId = /^095(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/
const query = (id) => "GISLINK = '" + id + "'"
function parcel(data, id) {
  if (
    typeof id !== 'string' ||
    !parcelId.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    p?.GISLINK !== id ||
    p.COUNTY_ID !== 95 ||
    p.GISLINK_1 !== id ||
    clean(p.GISLINK2) ||
    clean(p.GROUP_LETT) !== clean(p.GP) ||
    p.PARCELWP_1 !== p.PARCELWP ||
    clean(p.SI) ||
    p.UNLISTOWN !== 'N' ||
    p.UNLISTJAN1 !== 'N' ||
    p.COUNTY !== 'WILSON' ||
    p.JUR !== '095' ||
    p.PARID !== id.slice(3) + ' 000' ||
    p.PARCELID !== '095 ' + p.PARID + ' ' + p.TAXYR ||
    clean(p.CMAP) !== id.slice(3, 7).trim() || // MAP can name the base sheet alone. An explicit suffix must agree.
    ![clean(p.CMAP), id.slice(3, 6)].includes(clean(p.MAP)) ||
    clean(p.ID) !== clean([p.CMAP, p.GP, p.PARCELWP].join(' ')) ||
    clean(p.GP) !== id[8].trim() ||
    p.PARCEL !== id.slice(-5) ||
    p.PARCELWP !== id.slice(-5, -2) + '.' + id.slice(-2) ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1
  )
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*[A-Z]?$/.test(clean(p.ST_NUM)) ||
    !clean(p.STREET) ||
    /^9{5,}/.test(clean(p.ST_NUM)) ||
    /\b(?:REDACTED|UNLOCATED|MULTIPLE|VARIOUS|NONAME|NO NAME|NO STREET|X+|NOT PROVIDED)\b/.test(
      clean(p.STREET),
    ) ||
    clean(p.ADDRESS) !== clean(p.STREET) + ' ' + clean(p.ST_NUM) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|TBA|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|N\/A|INVALID|TEST|UNDETERMINED|UNADDRESSED|NA|UNDEFINED|NOT AVAILABLE|PLACEHOLDER|TBC|PENDING|UNDEVELOPED)\b/.test(
      clean(p.STREET),
    )
  )
    throw invalidSourceRecord;
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !(
              Number.isFinite(x) &&
              Number.isFinite(y) &&
              x > -86.61 &&
              x < -85.99 &&
              y > 35.94 &&
              y < 36.39
            ),
        ),
    )
  )
    throw invalidSourceRecord;
  return p
}
function owner(raw) {
  if (
    !raw ||
    /\b(?:ETALS?|ET ALS?|ETUX|ET UX|ETVIR|ET VIR|ET|TRUST|TR|TRUSTEE|ESTATE|HEIRS|UNKNOWN|UNLISTED|REDACTED|CONFIDENTIAL|WITHHELD)\b/.test(
      raw,
    )
  )
    return
  if (/^(?:C\/O|ATTN|%|CARE OF) /.test(raw)) return
  if (/ (?:L\.?L\.?C\.?|LTD|CORP|INC|LP|LLP)\.?$/.test(raw))
    return ['company', { name: raw, sunbiz_document_number: null }]
  if (
    /\b(?:OF|AND|OR)\b/.test(raw) ||
    !/^[A-Z]+(?:[-'][A-Z]+)*(?: [A-Z]+(?:[-'][A-Z]+)*){1,3}$/.test(raw) ||
    /\b(?:TRANSMISSION|PIPELINE|ASSOCIATES|COMPANY|BANK|CHURCH|HOMES|ENTERPRISES|HOLDINGS|CONSTRUCTION|PROPERTIES|INVESTMENTS|COUNTY|CITY|DEVELOPMENT|PARTNERSHIP|LLC|INC|ASSOCIATION|FOUNDATION|PARTNERS|AUTHORITY|FAMILY)\b/.test(
      raw,
    )
  )
    return
  const parts = raw.split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts[0].length < 2) return
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  return [
    'person',
    {
      last_name: title(parts[0]),
      first_name: title(parts[1]),
      middle_name: parts[2] ? parts.slice(2).map(title).join(' ') : null,
      suffix_name: suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function mailing(p) {
  const raw = clean(p.MAILADDR)
  const line = /^(\d+[A-Z]?) (.+)$/.exec(raw)
  const zip = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(p.ZIP))
  if (
    !line ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(clean(p.MAILCITY)) ||
    !/^[A-Z]{2}$/.test(clean(p.STATE)) ||
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|VACANT)\b/.test(clean(p.MAILCITY)) ||
    clean(p.MAILLINE2) ||
    clean(p.MAILLINE1) !== raw ||
    clean(p.MAILLINE3) !== clean(p.MAILCITY) + ' ' + clean(p.STATE) + ' ' + clean(p.ZIP)
  )
    return
  try {
    return {
      ...address(line[1], line[2].replace(/\./g, '')),
      city_name: clean(p.MAILCITY),
      state_code: clean(p.STATE),
      postal_code: zip[1],
      plus_four_postal_code: zip[2] ?? null,
    }
  } catch {
    return
  }
}
function sales(p) {
  const records = []
  for (const prefix of ['', 'V_']) {
    const get = (k) => clean(p[prefix + k])
    const raw = get('SALEDATE'),
      price = p[prefix + 'PRICE']
    const ref = get('DEEDBKPG')
    if (!raw && !get('SALEYEAR') && !price && !ref && !get(prefix ? 'SALELABL' : 'SALELABEL'))
      continue
    const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
    if (!date || date[3] !== get('SALEYEAR') || +date[3] < 1800 || raw === '12/30/1899')
      throw invalidSourceRecord;
    const iso = date[3] + '-' + date[1] + '-' + date[2]
    if (new Date(iso).toISOString().slice(0, 10) !== iso || Date.parse(iso) > Date.now())
      throw invalidSourceRecord;
    const label = get(prefix ? 'SALELABL' : 'SALELABEL')
    const shown = /^(\d{4}) \$([\d,]+)(?: |$)/.exec(label)
    if (
      (price != null && (!Number.isFinite(price) || price < 0)) ||
      (shown && (shown[1] !== date[3] || +shown[2].replace(/,/g, '') !== price))
    )
      throw invalidSourceRecord;
    // Keep an A-coded sale with a single book/page. Reject shared or
    // ambiguous consideration, including an earlier vacant parent tract.
    const priced =
      price > 0 &&
      get('AR') === 'A' &&
      ['I', 'V'].includes(get('VI')) &&
      /^[A-Z0-9]+\/[A-Z0-9]+$/.test(ref) &&
      !(get('VI') === 'V' && clean(p.LOT) && clean(p.DEEDBKPG) !== clean(p.V_DEEDBKPG)) &&
      !/MULTI|GROUP|BULK|PACKAGE|TRACTS|PARCELS/.test(label + ' ' + clean(p.NOTE))
    const previous = records.find((r) =>
      ref ? ref === r.ref : !r.ref && r.sale.ownership_transfer_date === iso,
    )
    if (previous) {
      if (previous.price !== price || previous.sale.ownership_transfer_date !== iso)
        throw invalidSourceRecord;
      if (!priced) delete previous.sale.purchase_price_amount
      continue
    }
    const sale = { ownership_transfer_date: iso }
    if (priced) sale.purchase_price_amount = price
    records.push({ sale, ref, price })
  }
  return records.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}
function assessment(p) {
  if (
    ![p.IMPVAL, p.LANDVAL, p.APPRAISAL].every((n) => Number.isFinite(n) && n >= 0) ||
    p.APPRAISAL !== p.IMPVAL + p.LANDVAL
  )
    throw Error('Incomplete or conflicting appraisal')
  return {
    tax_year: p.TAXYR,
    property_land_amount: p.LANDVAL,
    property_building_amount: p.IMPVAL,
    property_market_value_amount: p.APPRAISAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
const suffix = {
  DRIVE: 'Dr',
  DR: 'Dr',
  ROAD: 'Rd',
  RD: 'Rd',
  WAY: 'Way',
  STREET: 'St',
  ST: 'St',
  LANE: 'Ln',
  LN: 'Ln',
  COURT: 'Ct',
  CT: 'Ct',
  AVENUE: 'Ave',
  AVE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  BLVD: 'Blvd',
  CIRCLE: 'Cir',
  CIR: 'Cir',
  COVE: 'Cv',
  CV: 'Cv',
  HIGHWAY: 'Hwy',
  HWY: 'Hwy',
  PIKE: 'Pike',
  PARKWAY: 'Pkwy',
  PKWY: 'Pkwy',
  TRAIL: 'Trl',
  TRL: 'Trl',
  TERRACE: 'Ter',
  TER: 'Ter',
  PLACE: 'Pl',
  PL: 'Pl',
  PASS: 'Pass',
  LOOP: 'Loop',
  POINT: 'Pt',
  PT: 'Pt',
  TRACE: 'Trce',
  TRCE: 'Trce',
  RUN: 'Run',
  RIDGE: 'Rdg',
  RDG: 'Rdg',
  PATH: 'Path',
  BEND: 'Bnd',
  WALK: 'Walk',
  SQUARE: 'Sq',
  SQ: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  SE: 'SE',
  NW: 'NW',
  SW: 'SW',
}
function address(number, street) {
  const unit = / (?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(street)
  const words = (unit ? street.slice(0, unit.index) : street).split(' ')
  const post = words.length > 2 && dirs[words.at(-1)] ? dirs[words.pop()] : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dirs[words[0]] ? dirs[words.shift()] : null
  const name = words.join(' ')
  if (
    !type ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|AND|OR|LOT|BOX|NONE|TBD|UNKNOWN|UNASSIGNED|NULL|VACANT|NO ADDRESS)\b/.test(
      name,
    ) ||
    (type !== 'Hwy' && /\b\d+\b/.test(name)) ||
    /^(?:0+|NONE|UNKNOWN|TBD|NULL|TBA|UNASSIGNED|UNIT|APT|SUITE|STE|BLDG)$/.test(unit?.[1]) ||
    (words.length > 1 && words.slice(0, -1).some((w) => suffix[w])) ||
    words.some((w) => /^(?:N|S|E|W|NW|NE|SE|SW)$/.test(w))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    country_code: 'US',
    state_code: 'TN',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c] = input.captures.captures
  const q = c?.request.multiValueQueryString
  const where = q?.where?.[0]
  const id = /^GISLINK = '([^']+)'$/.exec(where)?.[1]
  if (
    input.captures.captures.length !== 1 ||
    c.name !== 'cama' ||
    c.request.url !== layer ||
    c.request.method !== 'GET' ||
    c.request.body != null ||
    !id ||
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    q.f?.join() !== 'json' ||
    q.returnGeometry?.join() !== 'true' ||
    q.outSR?.join() !== '4326' ||
    q.outFields?.join() !== '*' ||
    q.where.length !== 1 ||
    where !== query(id) ||
    !input.capture_documents?.cama
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('cama'))
  const p = parcel(data, id)
  const rings = data.features[0].geometry.rings
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.cama,
  )
  // STATE and ZIP describe MAILADDR. The situs has only a city code, not a city name.
  const site = { ...address(clean(p.ST_NUM), clean(p.STREET)), county_name: 'Wilson' }
  await emit('normalized_address', site)
  const property = {
    parcel_identifier: p.GISLINK,
    property_legal_description_text: null,
    property_type:
      {
        '01 SINGLE FAMILY': 'SingleFamily',
        '02 DUPLEX': 'Duplex',
        '40 WAREHOUSE': 'Building',
        '50 MANUFACTURED': 'ManufacturedHome',
      }[clean(p.IMP)] || 'LandParcel',
  }
  if (property.property_type === 'Duplex')
    Object.assign(property, {
      structure_form: 'Duplex',
      number_of_units: 2,
      number_of_units_type: 'Two',
    })
  const usage = {
    '00 RESIDENTIAL': 'Residential',
    '08 COMMERCIAL': 'Commercial',
    '11 AGRICULTURAL': 'Agricultural',
    '09 INDUSTRIAL': 'Industrial',
  }
  if (clean(p.PT) === '05 RELIGIOUS' && /\bCHURCH\b/.test(clean(p.OWNER)))
    property.property_usage_type = 'Church'
  if (usage[clean(p.PT)]) property.property_usage_type = usage[clean(p.PT)]
  for (const [field, key] of [
    ['YRBLT', 'property_structure_built_year'],
    ['EFFYRBLT', 'property_effective_built_year'],
  ]) {
    if (Number.isInteger(p[field]) && p[field] >= 1700 && p[field] <= p.TAXYR)
      property[key] = p[field]
  }
  if (p.BLDGS > 0) property.build_status = 'Improved'
  if (
    ['SingleFamily', 'Duplex', 'ManufacturedHome'].includes(property.property_type) &&
    p.SFLA > 0 &&
    Number.isSafeInteger(p.SFLA)
  )
    property.livable_floor_area = String(p.SFLA)
  if (clean(p.SUBDIV)) property.subdivision = p.SUBDIV.trim()
  if (clean(p.ZONING)) property.zoning = p.ZONING.trim()
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const place = {
    township: null,
    range: null,
    section: null,
    block: clean(p.BLOCK) || null,
    lot: clean(p.LOT) || null,
  }
  if (p.LATITUDE > 35.94 && p.LATITUDE < 36.39 && p.LONGITUDE > -86.61 && p.LONGITUDE < -85.99)
    Object.assign(place, { latitude: p.LATITUDE, longitude: p.LONGITUDE })
  await emit('location', place)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Wilson County GIS, Wilson Parcels',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('tax', assessment(p))
  await link('property_has_tax', 'property', 'tax')

  const history = sales(p)
  for (const [i, { sale, ref }] of history.entries()) {
    const key = 'sales_history_' + i
    await emit('sales_history', sale, key)
    const bk = /^([A-Z0-9]+)\/([A-Z0-9]+)$/.exec(ref)
    if (bk) {
      const deed = 'deed_' + i
      await emit('deed', { book: bk[1], page: bk[2] }, deed)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file')
    }

    await link('property_has_sales_history', 'property', key)
  }
  await emit('parcel', { parcel_identifier: p.GISLINK })
  await link('property_has_parcel', 'property', 'parcel')
  // ArcGIS polygons use clockwise exteriors. Preserve every exterior as
  // its own geometry. An interior ring cannot be represented as a parcel.
  const clockwise = (ring) => {
    const [x0, y0] = ring[0]
    let twiceArea = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [nx, ny] = ring[i]
      twiceArea += (x - x0) * (ny - y0) - (nx - x0) * (y - y0)
    }
    return twiceArea < 0
  }
  if (rings.every(clockwise)) {
    for (const [index, ring] of rings.entries()) {
      const name = 'geometry_' + index
      await emit(
        'geometry',
        { polygon: ring.map(([longitude, latitude]) => ({ latitude, longitude })) },
        name,
      )
      await link('parcel_has_geometry', 'parcel', name)
    }
  }
  const acres = p.CAMADEEDAC > 0 ? p.CAMADEEDAC : p.CAMACALCAC
  if (Number.isFinite(acres) && acres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: Math.round(acres * 43560),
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
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isInteger(p.BLDGS) && p.BLDGS > 0) {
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
    structure.number_of_buildings = p.BLDGS
    if (p.STORIES > 0) structure.number_of_stories = p.STORIES
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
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
  const [water, sewer] = clean(p.WATERSEWER).replace(/^\d+ /, '').split('/')
  utility.water_source_type = { PUBLIC: 'Public', WELL: 'Well' }[water] ?? null
  utility.sewer_type = { PUBLIC: 'Public', SEPTIC: 'Septic' }[sewer] ?? null
  // The schema allows only one availability value. Prefer electricity where reported.
  if (/^\d+ PUBLIC$/.test(clean(p.ELEC))) utility.public_utility_type = 'ElectricityAvailable'
  else if (/PUBLIC - NATURAL GAS/.test(clean(p.GAS)))
    utility.public_utility_type = 'NaturalGasAvailable'
  if (utility.public_utility_type || utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  if (p.UNLISTOWN === 'N') {
    // Spouse continuations are not independently surname-first owner lines.
    const lines = [clean(p.OWNER), clean(p.OWNER2)]
    // An OSAP company name must explicitly extend the owner, with only
    // a legal suffix. Care-of addressees never establish another owner.
    const recorded = clean(p.OSAP_NAME)
    if (recorded && recorded.replace(/,? (?:LP|LLC|INC|CORP)\.?$/, '') === lines[0])
      lines[0] = recorded
    if (/\bCHURCH\b/.test(lines[0]) && clean(p.PT) === '05 RELIGIOUS') {
      // The organization is named directly on the roll.
      lines[1] = ''
    }
    const others = /^(.+?) ET ?ALS?$/.exec(lines[0])
    if (others) {
      lines[0] = others[1]
      // Only parse complete additional names in an explicit two-party continuation.
      const pair = /^([A-Z]{2,}) ([A-Z]{2,}) & ([A-Z]{2,}) ([A-Z]{2,})$/.exec(lines[1])
      lines[1] = ''
      if (pair && pair[2] === lines[0].split(' ')[0]) {
        lines.push(pair[2] + ' ' + pair[1], pair[4] + ' ' + pair[3])
      }
    }
    const spouses = /^(.+?) ET ?(?:UX|VIR)(?: (.+))?$/.exec(lines[0])
    if (spouses) {
      lines[0] = spouses[1]
      const second = clean([spouses[2], lines[1]].join(' ')).split(' ')
      lines[1] =
        second.length > 1 && second.at(-1) === lines[0].split(' ')[0]
          ? [second.at(-1), ...second.slice(0, -1)].join(' ')
          : ''
    }
    const owners =
      /\bCHURCH\b/.test(lines[0]) && clean(p.PT) === '05 RELIGIOUS'
        ? [['company', { name: lines[0], sunbiz_document_number: null }]]
        : [...new Set(lines)].map(owner).filter(Boolean)
    const mail = owners.length && mailing(p)
    if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
    for (const [i, [type, value]] of owners.entries()) {
      const key = type + '_' + i
      await emit(type, value, key)
      await link(type + '_has_property', key, 'property')
      if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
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
