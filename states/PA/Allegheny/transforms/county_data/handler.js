const endpoint = 'https://data.wprdc.org/api/3/action/datastore_search'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (x) => clean(x).toUpperCase()
const pin = (id) => typeof id === 'string' && /^\d{4}[A-Z]\d{5}[A-Z0-9]{6}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|UNDETERMINED|MISSING|TBA|PENDING|NOT APPLICABLE|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|NOT PROVIDED|UNDEFINED|UNDEVELOPED)\b/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function date(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s !== '1899-12-30' &&
      s !== '1900-01-01' &&
      s < '2100-01-01' &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid date',
  )
  return s
}
function query(filters, limit) {
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [String(limit)] }
}
function select(data, q) {
  const r = data.result,
    f = JSON.parse(q.filters[0])
  check(
    data.success === true &&
      !data.error &&
      r?.resource_id === resource &&
      Array.isArray(r.records) &&
      r.total === r.records.length &&
      r.total <= Number(q.limit[0]) &&
      Object.keys(r.filters).length === Object.keys(f).length &&
      Object.keys(f).every((k) => JSON.stringify(f[k]) === JSON.stringify(r.filters[k])),
    'Wrong resource, query or incomplete response',
  )
  return r.records
}
function address(num, street, unit, city, state, zip, municipality) {
  const words = street.split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const end = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
    }[end] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz Pike Park'
      .split(' ')
      .find((v) => v.toUpperCase() === end)
  const name = words.join(' ')
  check(
    /^[1-9]\d*(?:[A-Z]| 1\/2)?$/.test(num) &&
      suffix &&
      /^[A-Z0-9 '\-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX|ADDRESS)\b|\b(?:ST|DR|RD|AVE|LN|BLVD) \d+/.test(name) &&
      !missing.test(street),
    'Invalid or ambiguous street',
  )
  check(
    /^[A-Z][A-Z '\-]*$/.test(city) && !missing.test(city) && state === 'PA' && /^1[56]\d{3}$/.test(zip),
    'Invalid property city, state or ZIP',
  )
  check(
    !unit || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) && !missing.test(unit) && !/^0+$/.test(unit)),
    'Invalid property unit',
  )
  const site = {
    country_code: 'US',
    state_code: state,
    county_name: 'Allegheny',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  }
  if (municipality && !missing.test(municipality))
    site.municipality_name = municipality.replace(/^\d+(?:TH|ND|ST|RD) WARD - /, '')
  return site
}

const resource = '65855e14-549e-4992-b5be-d629afc676fa'
const parcelQuery = (id) => query({ PARID: id }, 2)
function siteOf(r) {
  const f = upper(r.PROPERTYFRACTION)
  check(Object.hasOwn(r, 'PROPERTYUNIT') && (!f || /^(?:[A-Z]|1\/2)$/.test(f)), 'Unresolved fraction or unit')
  return address(
    clean(r.PROPERTYHOUSENUM) + (f === '1/2' ? ' ' : '') + f,
    upper(r.PROPERTYADDRESS),
    upper(r.PROPERTYUNIT),
    upper(r.PROPERTYCITY),
    upper(r.PROPERTYSTATE),
    clean(r.PROPERTYZIP),
    upper(r.MUNIDESC),
  )
}
function parcel(data, id) {
  const rows = select(data, parcelQuery(id))
  check(pin(id) && rows.length === 1 && rows[0].PARID === id, 'Missing or conflicting parcel')
  siteOf(rows[0])
  return rows[0]
}

function transfers(r) {
  const rows = []
  for (const [dateKey, priceKey] of [
    ['SALEDATE', 'SALEPRICE'],
    ['PREVSALEDATE', 'PREVSALEPRICE'],
    ['PREVSALEDATE2', 'PREVSALEPRICE2'],
  ]) {
    const raw = clean(r[dateKey]),
      amount = r[priceKey]
    if (!raw) {
      check(amount == null || amount === 0, 'Sale amount without a date')
      continue
    }
    const m = /^(\d\d)-(\d\d)-(\d{4})$/.exec(raw)
    const iso = m ? m[3] + '-' + m[1] + '-' + m[2] : raw
    rows.push({ date: date(iso), raw, amount, record: dateKey === 'SALEDATE' ? r : null })
  }
  return rows
}
function predicate(t) {
  return ['SALE', 'PREVSALE', 'PREVSALE2']
    .map((prefix) => {
      const key = prefix.replace(/2$/, ''),
        suffix = prefix.endsWith('2') ? '2' : ''
      return (
        '("' +
        key +
        'DATE' +
        suffix +
        '"=\'' +
        t.raw +
        '\' AND "' +
        key +
        'PRICE' +
        suffix +
        '"=' +
        t.amount +
        ')'
      )
    })
    .join(' OR ')
}

// Count parcels in the same publisher table only. Do not bring in other parcels' attributes.
function priceQuery(rows) {
  const cols = []
  for (const [i, t] of rows.entries()) {
    const r = t.record
    check(
      t.amount == null || (Number.isFinite(t.amount) && t.amount >= 0 && t.amount <= Number.MAX_SAFE_INTEGER),
      'Invalid consideration',
    )
    if (
      !t.amount ||
      (r && (upper(r.SALECODE) === 'H' || /MULT(?:I|IPLE)|MORE THAN ONE|GROUP OF/.test(upper(r.SALEDESC))))
    )
      continue
    let test = predicate(t)
    if (
      r &&
      /^\d+$/.test(r.DEEDBOOK) &&
      /^\d+$/.test(r.DEEDPAGE) &&
      Number(r.DEEDBOOK) > 0 &&
      Number(r.DEEDPAGE) > 0
    )
      test += ' OR ("DEEDBOOK"=\'' + r.DEEDBOOK + '\' AND "DEEDPAGE"=\'' + r.DEEDPAGE + "')"
    cols.push('count(DISTINCT CASE WHEN ' + test + ' THEN "PARID" END) AS n' + i)
  }
  return cols.length ? 'SELECT ' + cols.join(',') + ' FROM "' + resource + '"' : null
}
function counts(data, sql) {
  const r = data.result
  check(
    data.success === true && !data.error && r?.sql === sql && r.records?.length === 1 && !r.records_truncated,
    'Invalid allocation evidence',
  )
  const keys = sql.match(/n\d+(?=,| FROM)/g),
    row = r.records[0]
  check(
    keys.length === Object.keys(row).length && keys.every((k) => Number.isSafeInteger(row[k]) && row[k] > 0),
    'Missing transfer count',
  )
  return row
}

const blankStructure = {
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
const blankLot = {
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
const blankLayout = {
  space_type: null,
  flooring_material_type: null,
  size_square_feet: null,
  has_windows: null,
  window_design_type: null,
  window_material_type: null,
  window_treatment_type: null,
  furnished: null,
  paint_condition: null,
  flooring_wear: null,
  clutter_level: null,
  visible_damage: null,
  countertop_material: null,
  cabinet_style: null,
  fixture_finish_quality: null,
  design_style: null,
  natural_light_quality: null,
  decor_elements: null,
  pool_type: null,
  pool_equipment: null,
  spa_type: null,
  safety_features: null,
  view_type: null,
  lighting_features: null,
  condition_issues: null,
  pool_condition: null,
  pool_surface_type: null,
  pool_water_quality: null,
}
const blankUtility = {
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

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let serial = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++serial, from, to })
  async function evidence(key, url, q) {
    const c = captures.find((x) => x.name === key),
      r = c?.request,
      actual = r?.multiValueQueryString
    check(
      r?.method === 'GET' &&
        r.url === url &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(q[k]) === JSON.stringify(actual[k])) &&
        input.capture_documents[key],
      'Conflicting ' + key + ' evidence',
    )
    const ref = 'source_http_request_' + key
    await writeJson(ref, r)
    await link('source_http_request_has_source_document', ref, input.capture_documents[key])
  }
  async function add(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
  }
  async function attach(type, value, key = type) {
    await add(type, value, key)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.result?.records?.[0]?.PARID
  const record = parcel(data, id)
  await evidence('parcel', endpoint, parcelQuery(id))

  const r = record,
    title = 'property assessment'
  const use = upper(r.USEDESC)
  const types = {
    'SINGLE FAMILY': 'SingleFamily',
    'TWO FAMILY': '2Units',
    'THREE FAMILY': '3Units',
    'FOUR FAMILY': '4Units',
    'VACANT LAND': 'VacantLand',
    TOWNHOUSE: 'Townhouse',
    CONDOMINIUM: 'Condominium',
    'MOBILE HOME': 'MobileHome',
  }
  const property = {
    parcel_identifier: id,
    property_type: types[use] || 'LandParcel',
    property_legal_description_text:
      [r.LEGAL1, r.LEGAL2, r.LEGAL3].map(clean).filter(Boolean).join(' ') || null,
  }
  const usage = {
    R: 'Residential',
    C: 'Commercial',
    I: 'Industrial',
    G: 'GovernmentProperty',
    F: 'Agricultural',
    U: 'Utility',
  }[r.CLASS]
  if (usage) property.property_usage_type = usage
  const units = { 'SINGLE FAMILY': 1, 'TWO FAMILY': 2, 'THREE FAMILY': 3, 'FOUR FAMILY': 4 }[use]
  if (units) {
    property.number_of_units = units
    property.number_of_units_type = ['', 'One', 'Two', 'Three', 'Four'][units]
  }
  if (use === 'CONDOMINIUM') property.ownership_estate_type = 'Condominium'
  if (use === 'TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  if (use === 'VACANT LAND') property.build_status = 'VacantLand'
  if (r.YEARBLT) {
    check(
      Number.isInteger(r.YEARBLT) && r.YEARBLT >= 1600 && r.YEARBLT <= r.TAXYEAR && use !== 'VACANT LAND',
      'Invalid building year',
    )
    property.property_structure_built_year = r.YEARBLT
    property.build_status = 'Improved'
  }
  const sub =
    /^(.+? (?:SUBDIVISION|PLAN|PRD)(?: - PHASE \d+| REVISION NO \d+)?)(?= (?:#?\d+(?:-\d+)?|PT-\d+) LOT\b| (?:LOT|PARCEL) | #?\d+$|$)/.exec(
      property.property_legal_description_text || '',
    )
  if (sub) property.subdivision = sub[1]
  if (use === 'SINGLE FAMILY' && upper(r.STYLEDESC) === 'SEMI DETACHED')
    property.structure_form = 'SingleFamilySemiDetached'

  const site = siteOf(r)
  await add('property', property)
  await attach('normalized_address', site)
  const location = { township: null, range: null, section: null, block: null }
  const lotNumber = /\bLOT (\d+[A-Z]?)\s*=/.exec(property.property_legal_description_text || '')
  if (lotNumber) location.lot = lotNumber[1]
  else {
    const planLot = /\bPLAN #?(\d+) LOT\b/.exec(property.property_legal_description_text || '')
    if (planLot) location.lot = planLot[1]
  }
  await attach('location', location)
  const original_url =
    endpoint +
    '?' +
    Object.entries(parcelQuery(id))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v))
      .join('&')
  await attach('file', { name: 'Allegheny County ' + title + ' ' + id + '.json', original_url })

  const year = r.TAXYEAR
  check(Number.isInteger(year) && year >= 1900 && year < 2100, 'Missing tax year')
  for (const prefix of ['COUNTY', 'FAIRMARKET', 'LOCAL']) {
    const land = r[prefix + 'LAND'],
      bldg = r[prefix + 'BUILDING'],
      total = r[prefix + 'TOTAL']
    check(
      [land, bldg, total].every((v) => Number.isFinite(v) && v >= 0) && land + bldg === total,
      'Missing or conflicting ' + prefix + ' valuation',
    )
  }
  const tax = {
    tax_year: year,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: r.COUNTYBUILDING,
    property_land_amount: r.COUNTYLAND,
    property_assessed_value_amount: r.COUNTYTOTAL,
    property_market_value_amount: r.FAIRMARKETTOTAL,
  }
  if (r.TAXCODE === 'T') {
    tax.county_taxable_value_amount = r.COUNTYTOTAL
    tax.property_taxable_value_amount = r.COUNTYTOTAL
    tax.school_taxable_value_amount = r.LOCALTOTAL
    if (/\bWARD - PITTSBURGH$/.test(upper(r.MUNIDESC))) tax.city_taxable_value_amount = r.LOCALTOTAL
  }
  await attach('tax', tax)
  const homestead = r.HOMESTEADFLAG === 'HOM'
  if (homestead) {
    await add('tax_exemption', { exemption_type: 'Homestead', tax_year: year })
  }

  for (const [jurisdiction_type, jurisdiction_name] of [
    ['County', 'Allegheny County'],
    ['School District', clean(r.SCHOOLDESC)],
    ['Municipal', site.municipality_name],
  ]) {
    if (!jurisdiction_name || missing.test(upper(jurisdiction_name))) continue
    const key = 'tax_jurisdiction_' + jurisdiction_type.split(' ')[0].toLowerCase()
    await add('tax_jurisdiction', { jurisdiction_name, jurisdiction_type }, key)
    await link('tax_has_tax_jurisdiction', 'tax', key)
    if (homestead && jurisdiction_type === 'County')
      await link('tax_jurisdiction_has_tax_exemption', key, 'tax_exemption')
  }
  await attach('parcel', { parcel_identifier: id })
  if (r.LOTAREA > 0) {
    check(Number.isSafeInteger(r.LOTAREA), 'Invalid lot area')
    await attach('lot', { ...blankLot, lot_area_sqft: r.LOTAREA, lot_size_acre: r.LOTAREA / 43560 })
  }
  const structure = {}
  if (upper(r.STYLEDESC) === 'SEMI DETACHED') structure.attachment_type = 'SemiDetached'
  if (Number(r.STORIES) > 0 && Number.isFinite(Number(r.STORIES)))
    structure.number_of_stories = Number(r.STORIES)
  const style = ['Colonial', 'Ranch', 'Tudor', 'Victorian', 'Contemporary', 'Farmhouse', 'Craftsman'].find(
    (x) => upper(x) === upper(r.STYLEDESC),
  )
  const walls = [
    'Brick',
    'Vinyl Siding',
    'Wood Siding',
    'Stucco',
    'Concrete Block',
    'Natural Stone',
    'Metal Siding',
  ].find((x) => upper(x) === upper(r.EXTFINISH_DESC))
  const foundation = {
    FULL: 'Full Basement',
    PART: 'Partial Basement',
    CRAWL: 'Crawl Space',
    'CRAWL SPACE': 'Crawl Space',
  }[upper(r.BASEMENTDESC)]
  const roof = ['Shingle', 'Metal', 'Tile', 'Wood', 'Concrete'].find((x) => upper(x) === upper(r.ROOFDESC))
  if (style) structure.architectural_style_type = style
  if (walls) structure.exterior_wall_material_primary = walls
  if (foundation) structure.foundation_type = foundation
  if (roof) structure.roof_material_type = roof
  if (Object.keys(structure).length) await attach('structure', { ...blankStructure, ...structure })
  const hvac = upper(r.HEATINGCOOLINGDESC)
  if (/^CENTRAL HEAT( WITH AC)?$/.test(hvac))
    await attach('utility', {
      ...blankUtility,
      heating_system_type: 'Central',
      cooling_system_type: hvac.endsWith('WITH AC') ? 'CentralAir' : null,
    })
  // Only describe the assessed dwelling with reported finished living area.
  if (Number.isInteger(r.FINISHEDLIVINGAREA) && r.FINISHEDLIVINGAREA > 0) {
    const base = { ...blankLayout, is_exterior: false, is_finished: true }
    if (Number.isSafeInteger(r.CARDNUMBER) && r.CARDNUMBER > 0) base.building_number = r.CARDNUMBER
    const building = {
      ...base,
      space_type: 'Building',
      space_type_index: '1',
      livable_area_sq_ft: r.FINISHEDLIVINGAREA,
    }
    if (r.YEARBLT) building.built_year = r.YEARBLT
    await attach('layout', building)
    if (Object.keys(structure).length) await link('layout_has_structure', 'layout', 'structure')
    if (/^CENTRAL HEAT( WITH AC)?$/.test(hvac)) await link('layout_has_utility', 'layout', 'utility')
    let index = 0
    for (const [field, space_type] of [
      ['BEDROOMS', 'Bedroom'],
      ['FULLBATHS', 'Full Bathroom'],
      ['HALFBATHS', 'Half Bathroom / Powder Room'],
    ]) {
      const amount = r[field]
      if (amount == null) continue
      check(Number.isInteger(amount) && amount >= 0 && amount <= 100, 'Invalid room count')
      for (let i = 1; i <= amount; i++) {
        const key = 'layout_' + ++index
        await add('layout', { ...base, space_type, space_type_index: String(i) }, key)
        await link('layout_has_layout', 'layout', key)
      }
    }
  }

  const rows = transfers(record)
  const sql = priceQuery(rows)
  check(captures.length === (sql ? 2 : 1), 'Unexpected or missing evidence')
  let multiplicity = {}
  if (sql) {
    await evidence('allocation', endpoint + '_sql', { sql: [sql] })
    multiplicity = counts(JSON.parse(await readCapture('allocation')), sql)
  }
  for (const [i, t] of rows.entries()) {
    const sale = { ownership_transfer_date: t.date }
    if (multiplicity['n' + i] === 1) sale.purchase_price_amount = t.amount
    const key = 'sales_history_' + (i + 1)
    await add('sales_history', sale, key)
    if (sql && Object.hasOwn(multiplicity, 'n' + i))
      await link('sales_history_has_source_http_request', key, 'source_http_request_allocation')

    await link('property_has_sales_history', 'property', key)
    if (t.record) {
      const deed = {}
      if (clean(r.DEEDBOOK) && !/^0+$/.test(clean(r.DEEDBOOK))) deed.book = clean(r.DEEDBOOK)
      if (clean(r.DEEDPAGE) && !/^0+$/.test(clean(r.DEEDPAGE))) deed.page = clean(r.DEEDPAGE)
      if (Object.keys(deed).length) {
        await add('deed', deed)
        await link('sales_history_has_deed', key, 'deed')
      }
    }
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
