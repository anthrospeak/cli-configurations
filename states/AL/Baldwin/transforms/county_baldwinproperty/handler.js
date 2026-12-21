const root = 'https://baldwinproperty.countygovservices.com/Property/'
const post = (id, y) =>
  'PropertySearchYear=' + y + '&PropertySearchType=parcel&SearchCriteria.Criteria1=' + id
const summary = (r) => root + 'Summary?pcliID=' + r.pcliID + '&pan=' + r.panNUMBER
function latest(rows) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some((r) => !Number.isInteger(r.id) || r.id < 1900 || r.displayText !== String(r.id))
  )
    throw invalidSourceRecord;
  return Math.max(...rows.map((r) => r.id))
}
function result(html, id, year) {
  const raw = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html)
  const rows = raw ? JSON.parse(raw[1]) : []
  // The portal also returns personal accounts suffixed to this parcel. Never select those.
  const real = rows.filter((x) => x.ParcelNumber === id)
  const r = real[0]
  if (
    real.length !== 1 ||
    rows.length !== Number(raw[2]) ||
    rows.some(
      (x) =>
        x !== r &&
        !(
          x.PropertyType === 'Personal' &&
          typeof x.ParcelNumber === 'string' &&
          x.ParcelNumber.startsWith(id) &&
          /^\d+$/.test(x.ParcelNumber.slice(16))
        ),
    ) ||
    r.ParcelNumber !== id ||
    r.ParcelNumberFormatted.replace(/[.-]/g, '') !== id ||
    r.tyYEAR !== year ||
    r.tyYEAR_BILLING !== year ||
    r.IsPersonalTax !== false ||
    r.TaxType !== 'REAL' ||
    r.PropertyType !== 'Real' ||
    !Number.isSafeInteger(r.ParcelInfoID) ||
    r.ParcelInfoID <= 0 ||
    ![r.PIN, r.Account].every((s) => typeof s === 'string' && /^\d+$/.test(s))
  )
    throw invalidSourceRecord;
  return r
}
function years(html, r) {
  const m = /"dataSource":(\[\{"DisplayText":.*?\}\])/.exec(html)
  const list = m ? JSON.parse(m[1]) : []
  if (
    !list.some(
      (x) => x.TaxYear === r.tyYEAR && x.panNUMBER === r.Account && x.pcliID === r.ParcelInfoID,
    ) ||
    new Set(list.map((x) => x.TaxYear)).size !== list.length ||
    new Set(list.map((x) => x.pcliID)).size !== list.length ||
    list.some(
      (x) =>
        !Number.isInteger(x.TaxYear) ||
        x.TaxYear < 1900 ||
        x.TaxYear > r.tyYEAR ||
        x.TaxYearBilling !== x.TaxYear ||
        typeof x.panNUMBER !== 'string' ||
        !/^\d+$/.test(x.panNUMBER) ||
        !Number.isSafeInteger(x.pcliID) ||
        x.pcliID <= 0 ||
        !/^\d+,\d+$/.test(x.YearData) ||
        x.YearData.split(',')[0] !== String(x.pcliID) ||
        (x.TaxYear === r.tyYEAR && x.YearData.split(',')[1] !== r.Account),
    )
  )
    throw Error('Inconsistent assessment year links')
  // YearData is the link value. panNUMBER repeats the current account even before a transfer.
  return list.map((x) => ({ ...x, panNUMBER: x.YearData.split(',')[1] }))
}
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const optional = (v) =>
  !clean(v) || /^(?:N\/?A|NONE|NULL|UNKNOWN|0+)$/.test(upper(v)) ? null : clean(v)
const placeholder =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNDEFINED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NO NAME|NO SITUS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A|MULTIPLE|UNDEVELOPED|BOX|PRIVATE ROAD)\b/
function address(value, city = '') {
  const s = upper(value)
    .replace(/\./g, '')
    .replace(/\bU S HWY\b/g, 'US HWY')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      s,
    )
  if (
    !m ||
    placeholder.test(s) ||
    placeholder.test(upper(city)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(upper(city))) ||
    /^0+$/.test(m[3])
  )
    throw Error('Missing or placeholder situs')
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    VILLAGE: 'VLG',
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts'
      .split(' ')
      .find((x) => upper(x) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix && !/^(?:STATE|CO|COUNTY|US|AL) (?:HWY|RD|ROAD|HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number:
      /^(?:STATE|CO|COUNTY|US|AL) (?:HWY|RD|ROAD|HIGHWAY) (\d+[A-Z]?)$/.exec(name)?.[1] || null,
    city_name: upper(city) || null,
    county_name: 'Baldwin',
    state_code: 'AL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function location(lot, block, str, legal) {
  const parsed = /^(\d{1,2})-(\d{1,2}[NS])-(\d{1,2}[EW])$/.exec(upper(str))
  const printed = /\bSEC(?:TION)?\s*(\d{1,2})[ -]+T(\d{1,2}[NS])[ -]+R(\d{1,2}[EW])\b/.exec(
    upper(legal),
  )
  if (
    parsed &&
    printed &&
    [1, 2, 3].some((i) => parsed[i].replace(/^0/, '') !== printed[i].replace(/^0/, ''))
  )
    throw Error('Conflicting survey location')
  const parts = parsed || printed
  return {
    lot: optional(lot),
    block: optional(block),
    section: parts?.[1] || null,
    township: parts?.[2] || null,
    range: parts?.[3] || null,
  }
}
async function context({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const requests = new Map()
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name) || !input.capture_documents?.[name])
      throw Error('Missing or duplicate capture')
    requests.set(name, request)
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function emit(type, id, data, ...sources) {
    await writeJson(id, data)
    for (const source of sources) await link(type + '_has_source_http_request', id, key(source))
  }
  async function put(type, fields, ...sources) {
    await emit(type, type, fields, ...sources)
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        type,
      )
  }
  return { requests, link, emit, put, readCapture }
}
import { load } from 'cheerio'
function table($, selector) {
  const rows = []
  $(selector + ' tr').each((_, row) => {
    const cells = []
    $(row)
      .children('th,td')
      .each((_, el) => cells.push(clean($(el).text().replace(/\r?\n/g, ''))))
    if (cells.length) rows.push(cells)
  })
  return rows
}
function fields(rows) {
  const obj = {}
  for (const [k, v, ...rest] of rows) {
    if (!k || v == null || rest.length) continue
    if (obj[k] != null && obj[k] !== v) throw Error('Conflicting ' + k)
    obj[k] = v
  }
  return obj
}
function amount(s) {
  if (typeof s !== 'string' || !/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
    throw Error('Missing or malformed amount')
  return Number(s.replace(/[$,\s]/g, ''))
}
async function assessment(ctx, historical) {
  const c = await context(ctx)
  const { requests, readCapture, put, emit, link } = c
  const year = latest(JSON.parse(await readCapture('years')))
  const search = requests.get('search')
  const id = /Criteria1=(\d{16})$/.exec(search?.body)?.[1]
  if (
    !id ||
    search.body !== post(id, year) ||
    search.method !== 'POST' ||
    search.url !== root + 'Search' ||
    requests.get('years')?.url !== root + 'ValidTaxYears' ||
    requests.get('years').method !== 'GET'
  )
    throw invalidSourceRecord;
  const r = result(await readCapture('search'), id, year)
  const html = await readCapture('current')
  const versions = years(html, r)
  const site = address(r.PhysAddress)
  if (requests.size !== (historical ? versions.length + 2 : 3))
    throw Error('Wrong number of summaries')
  const cards = new Map()
  for (const row of versions) {
    const y = row.TaxYear
    if (!historical && y !== year) continue
    const name = y === year ? 'current' : 'year-' + y
    const req = requests.get(name),
      q = req?.multiValueQueryString
    if (
      req?.url !== root + 'Summary' ||
      req.method !== 'GET' ||
      Object.keys(q).length !== 2 ||
      q.pan?.length !== 1 ||
      q.pan[0] !== row.panNUMBER ||
      q.pcliID?.length !== 1 ||
      q.pcliID[0] !== String(row.pcliID)
    )
      throw invalidSourceRecord;
    const $ = load(y === year ? html : await readCapture(name))
    const info = fields(table($, '#collapseParcelInfo'))
    if (
      $('#TaxYear').attr('value') !== row.YearData ||
      info.PARCEL !== r.ParcelNumberFormatted ||
      info.PIN !== r.PIN ||
      info['ACCOUNT NUMBER'] !== row.panNUMBER ||
      !$('body').text().includes('Baldwin County, Alabama')
    )
      throw invalidSourceRecord;
    const line = info['PROPERTY ADDRESS']
    // Unnumbered land in a prior roll carries no independent address evidence.
    if (y === year || (line && !/^0(?: |$)/.test(line))) {
      if (JSON.stringify(address(line)) !== JSON.stringify(site))
        throw invalidSourceRecord;
    }
    const values = fields(table($, '#collapseSummaryPropertyValues'))
    const taxes = table($, '#collapseTaxInfo tbody').filter(
      (a) => a[2] === 'REAL' && a[1] === String(y),
    )
    if (taxes.length !== 1 || taxes[0][0] !== r.PIN) throw invalidSourceRecord;
    const tax = {
      tax_year: y,
      yearly_tax_amount: amount(taxes[0][3]),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_land_amount: amount(values['Land Value']),
      property_building_amount: amount(values['Improvement Value']),
      property_assessed_value_amount: amount(values['Assessment Value']),
      property_market_value_amount: amount(values['Total Appraised Value']),
      property_taxable_value_amount: amount(values['Total Taxable Value']),
    }
    const range =
      /currently viewing a record for the (\d{4}) tax year which began October 1, (\d{4}) and ended September 30, (\d{4})/.exec(
        clean($('body').text()),
      )
    if (range) {
      if (+range[1] !== y || +range[2] !== y - 1 || +range[3] !== y)
        throw Error('Tax period conflict')
      tax.period_start_date = range[2] + '-10-01'
      tax.period_end_date = range[3] + '-09-30'
    }
    if (y === year && tax.yearly_tax_amount !== r.TotalTax) throw invalidSourceRecord;
    const details = table($, '#collapseSummaryDetailInfo').slice(1)
    const homestead =
      details.some((a) => a[5] === 'Y') || /^H[1-4][A-Z]*$/.test(info['EXEMPT CODE'])
    cards.set(y, { $, info, name, tax, values, details, homestead, row })
  }
  const current = cards.get(year),
    $ = current.$
  const history = new Map()
  for (const a of table($, '#collapseTaxHistory').slice(1)) {
    const y = Number(a[0])
    if (a.length !== 7 || !/^\d{4}$/.test(a[0]) || history.has(y) || y > year)
      throw invalidSourceRecord;
    const tax = {
      tax_year: y,
      yearly_tax_amount: amount(a[2]),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    }
    if (a[5]) tax.property_market_value_amount = amount(a[5])
    if (a[6]) tax.property_assessed_value_amount = amount(a[6])
    const card = cards.get(y)
    if (card && Object.entries(tax).some(([k, v]) => v != null && card.tax[k] !== v))
      throw invalidSourceRecord;
    history.set(y, card?.tax || tax)
  }
  if (!history.has(year)) throw invalidSourceRecord;
  for (const [y, card] of cards) history.set(y, card.tax)
  const sub = fields(table($, '#collapseSummarySubdivision'))
  const legal = optional(current.info['LEGAL DESCRIPTION'])
  const loc = location(sub.Lot, sub.Block, sub['S/T/R'], legal)
  const buildings = [],
    extras = []
  $('.pt-parcel-summary-improvement').each((i) => {
    const rows = table($, '.pt-parcel-summary-improvement:eq(' + i + ')')
    const end = rows.findIndex((a) => a[0] === 'Materials and Features')
    const info = fields(end < 0 ? rows : rows.slice(0, end))
    // The assessor uses the same template, including "Living Area", for paving and fixtures.
    if (
      !/^\d{3}$/.test(info['Structure Code']) ||
      !rows.some((a) => a[0] === 'Foundation' || a[0] === 'Exterior Walls' || a[0] === 'Roof Type')
    )
      extras.push(info)
    else buildings.push({ info, rows })
  })
  const type = {
    'SINGLE FAMILY RESIDENCE': 'SingleFamily',
    'TOWNHOUSE UNIT': 'Townhouse',
    DUPLEX: 'Duplex',
    CONDOMINIUM: 'Condominium',
    'CONDOMINIUM UNIT': 'Condominium',
    'MOBILE HOME': 'MobileHome',
  }[upper(buildings[0]?.info.Structure)]
  const built =
    buildings.length &&
    buildings.every((b) => b.info['Year Built'] === buildings[0].info['Year Built'])
      ? Number(buildings[0].info['Year Built'])
      : null
  const retail = buildings.length && buildings.every((b) => /^RETAIL\b/.test(b.info.Structure))
  const property = {
    parcel_identifier: r.ParcelNumber,
    property_type: type || 'LandParcel',
    property_legal_description_text: legal,
    subdivision: optional(sub.Name) || undefined,
    property_usage_type: retail ? 'RetailStore' : type ? 'Residential' : undefined,
    property_structure_built_year: built >= 1700 && built <= year ? built : undefined,
    build_status: current.tax.property_building_amount > 0 ? 'Improved' : undefined,
  }
  if (type === 'Townhouse') property.structure_form = 'TownhouseRowhouse'
  if (type === 'Condominium') property.ownership_estate_type = 'Condominium'
  if (type === 'Duplex') {
    property.number_of_units = 2
    property.number_of_units_type = 'Two'
    property.structure_form = 'Duplex'
  }
  if (type === 'MobileHome') property.structure_form = 'MobileHome'
  await put('property', property, 'search', 'current')
  await put('normalized_address', site, 'search', 'current')
  if (Object.values(loc).some(Boolean)) await put('location', loc, 'current')
  await put(
    'file',
    { name: 'Baldwin assessment ' + id + ' ' + year, original_url: summary(current.row) },
    'current',
  )
  return { ...c, year, current, history, cards, buildings, extras, site, property }
}
const lotFields = [
  'lot_type',
  'lot_length_feet',
  'lot_width_feet',
  'lot_area_sqft',
  'landscaping_features',
  'view',
  'fencing_type',
  'fence_height',
  'fence_length',
  'driveway_material',
  'driveway_condition',
  'lot_condition_issues',
]
const layoutFields = [
  'space_type',
  'space_type_index',
  'flooring_material_type',
  'size_square_feet',
  'has_windows',
  'window_design_type',
  'window_material_type',
  'window_treatment_type',
  'is_finished',
  'furnished',
  'paint_condition',
  'flooring_wear',
  'clutter_level',
  'visible_damage',
  'countertop_material',
  'cabinet_style',
  'fixture_finish_quality',
  'design_style',
  'natural_light_quality',
  'decor_elements',
  'pool_type',
  'pool_equipment',
  'spa_type',
  'safety_features',
  'view_type',
  'lighting_features',
  'condition_issues',
  'is_exterior',
  'pool_condition',
  'pool_surface_type',
  'pool_water_quality',
]
const utilityFields = [
  'cooling_system_type',
  'heating_system_type',
  'public_utility_type',
  'sewer_type',
  'water_source_type',
  'plumbing_system_type',
  'plumbing_system_type_other_description',
  'electrical_panel_capacity',
  'electrical_wiring_type',
  'hvac_condensing_unit_present',
  'electrical_wiring_type_other_description',
  'solar_panel_type',
  'solar_panel_type_other_description',
  'smart_home_features',
  'smart_home_features_other_description',
  'hvac_unit_condition',
  'hvac_unit_issues',
]
const structureFields = [
  'architectural_style_type',
  'attachment_type',
  'exterior_wall_material_primary',
  'exterior_wall_material_secondary',
  'exterior_wall_condition',
  'exterior_wall_insulation_type',
  'flooring_material_primary',
  'flooring_material_secondary',
  'subfloor_material',
  'flooring_condition',
  'interior_wall_structure_material',
  'interior_wall_surface_material_primary',
  'interior_wall_surface_material_secondary',
  'interior_wall_finish_primary',
  'interior_wall_finish_secondary',
  'interior_wall_condition',
  'roof_covering_material',
  'roof_underlayment_type',
  'roof_structure_material',
  'roof_design_type',
  'roof_condition',
  'roof_age_years',
  'gutters_material',
  'gutters_condition',
  'roof_material_type',
  'foundation_type',
  'foundation_material',
  'foundation_waterproofing',
  'foundation_condition',
  'ceiling_structure_material',
  'ceiling_surface_material',
  'ceiling_insulation_type',
  'ceiling_height_average',
  'ceiling_condition',
  'exterior_door_material',
  'interior_door_material',
  'window_frame_material',
  'window_glazing_type',
  'window_operation_type',
  'window_screen_material',
  'primary_framing_material',
  'secondary_framing_material',
  'structural_damage_indicators',
]
function defaults(keys) {
  return Object.fromEntries(keys.map((k) => [k, null]))
}
function materials(rows, label) {
  return rows
    .filter((a) => a[0] === label)
    .map((a) => /^(.+?) - (\d+)$/.exec(a[1]))
    .filter(Boolean)
    .sort((a, b) => +b[2] - a[2])
}
async function components(c) {
  const { buildings, emit, link } = c
  for (const [i, { info: b, rows }] of buildings.entries()) {
    const n = i + 1
    const living = Number(b['Total Living Area'])
    const yr = Number(b['Year Built'])
    const features = (k) => {
      const [a, b] = materials(rows, k)
      return a && a[2] !== b?.[2] ? a[1] : null
    }
    const floors = materials(rows, 'Floors')
    const floor = {
      'LUXURY VINL PLA': 'Luxury Vinyl Plank',
      'TILE, CERAMIC': 'Ceramic Tile',
      'CARPET & UNDERLA': 'Carpet',
      LAMINATE: 'Laminate',
    }
    const exterior = {
      'C.B., 8" PLAIN': 'Concrete Block',
      'BRICK ON WOOD': 'Brick',
      BRICK: 'Brick',
      'VINYL SIDING': 'Vinyl Siding',
      'HARDIE PLANK': 'Fiber Cement Siding',
      STUCCO: 'Stucco',
      'WOOD SIDING': 'Wood Siding',
      'CONCRETE BLOCK': 'Concrete Block',
    }
    const roof = features('Roof Material')
    const structure = {
      ...defaults(structureFields),
      number_of_buildings: buildings.every((x) => /^[1-9]\d*$/.test(x.info['Building Count']))
        ? buildings.reduce((sum, x) => sum + Number(x.info['Building Count']), 0)
        : null,
      number_of_stories: Number(b.Stories) > 0 ? Number(b.Stories) : null,
      roof_design_type:
        { 'HIP-GABLE': 'Combination', HIP: 'Hip', GABLE: 'Gable', FLAT: 'Flat', SHED: 'Shed' }[
          features('Roof Type')
        ] || null,
      roof_material_type: /METAL/.test(roof) ? 'Metal' : /SHINGLE/.test(roof) ? 'Shingle' : null,
      foundation_type:
        { SLAB: 'Slab on Grade', 'CRAWL SPACE': 'Crawl Space' }[features('Foundation')] || null,
      exterior_wall_material_primary: exterior[features('Exterior Walls')] || null,
      interior_wall_surface_material_primary:
        features('Interior Finish') === 'DRYWALL' ? 'Drywall' : null,
      flooring_material_primary: floor[features('Floors')] || null,
      flooring_material_secondary:
        floors[1] && floors[1][2] !== floors[0][2] && floors[1][2] !== floors[2]?.[2]
          ? floor[floors[1][1]] || null
          : null,
    }
    const first = Number(b['1st Level Sq. Ft.']),
      higher = Number(b["Add'l Level Sq. Ft."])
    if (first > 0 && higher >= 0 && first + higher === living) {
      structure.finished_base_area = first
      structure.finished_upper_story_area = higher
    }
    const key = 'structure_' + n
    await emit('structure', key, structure, 'current')
    if (!i) await link('property_has_structure', 'property', key)
    const hvac = materials(rows, 'Heat/AC').find((a) => a[1] === 'FHA/AC')
    let building
    if (living > 0 && Number.isInteger(living)) {
      building = 'layout_building_' + n
      const layout = {
        ...defaults(layoutFields),
        space_type: 'Building',
        space_type_index: String(n),
        building_number: n,
        is_finished: true,
        is_exterior: false,
        livable_area_sq_ft: living,
        built_year: yr >= 1700 && yr <= c.year ? yr : null,
      }
      if (hvac && +hvac[2] === living) {
        layout.area_under_air_sq_ft = living
        layout.heated_area_sq_ft = living
      }
      await emit('layout', building, layout, 'current')
      await link('property_has_layout', 'property', building)
      await link('layout_has_structure', building, key)
    }
    if (hvac) {
      const u = 'utility_' + n
      await emit(
        'utility',
        u,
        {
          ...defaults(utilityFields),
          heating_system_type: 'Central',
          cooling_system_type: 'CentralAir',
        },
        'current',
      )
      if (!i) await link('property_has_utility', 'property', u)
      if (building) await link('layout_has_utility', building, u)
    }
  }
}
function owners(raw) {
  if (!optional(raw) || /\b(?:ETAL|ET AL|TRUST|ESTATE OF|C\/O|HEIRS|TRUSTEE)\b/.test(raw)) return []
  if (/\b(?:LLC|L L C|INC|CORP|LP|LTD)\.?$/.test(raw) && !raw.includes(' AND '))
    return [['company', { name: raw, sunbiz_document_number: null }]]
  const names = raw.split(' AND ')
  const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
  const parts = names.map((s) => /^([A-Z]{2,})(,?) ([A-Z]{2,})(?: ([A-Z]+))?$/.exec(s))
  // Only explicit surname-first syntax or repeated family name across two complete names.
  if (
    parts.some((m) => !m) ||
    !(parts.every((m) => m[2]) || (parts.length === 2 && parts[0][1] === parts[1][1]))
  )
    return []
  return parts.map((m) => [
    'person',
    {
      first_name: title(m[3]),
      last_name: title(m[1]),
      middle_name: title(m[4]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ])
}
async function ownerLinks(c) {
  const { info } = c.current,
    parties = owners(info.OWNER)
  if (!parties.length) return
  const mail =
    /^([^,]+?),\s*(?:(UNIT [\w-]+) *,\s*)?([A-Z '-]+), ([A-Z]{2}) (\d{5})(?:-?(\d{4}))?$/.exec(
      info['MAILING ADDRESS'],
    )
  let mailing
  if (mail && !/^(00000|99999)$/.test(mail[5])) {
    try {
      mailing = address(clean(mail[1]) + (mail[2] ? ' ' + mail[2] : ''), mail[3])
    } catch {}
    if (mailing) {
      delete mailing.county_name
      Object.assign(mailing, {
        state_code: mail[4],
        postal_code: mail[5],
        plus_four_postal_code: mail[6] || null,
      })
      await c.emit('normalized_address', 'normalized_address_mail', mailing, 'current')
    }
  }
  for (const [i, [type, data]] of parties.entries()) {
    const key = type + '_owner_' + i
    await c.emit(type, key, data, 'current')
    await c.link(type + '_has_property', key, 'property')
    if (mailing) await c.link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
}
async function mapPreparedRecord(ctx) {
  const c = await assessment(ctx, false)
  const { current, emit, put, link, history, year } = c
  await put('parcel', { parcel_identifier: c.property.parcel_identifier }, 'current', 'search')
  const acres = Number(current.values['Total Acres'])
  const dimensions = /^([\d.]+)' X ([\d.]+)' (?!IRR)LOT\b/i.exec(current.info['LEGAL DESCRIPTION'])
  const paving = c.extras.filter((x) => /^PAVEMENT (?:ASPHALT|CONCRETE|BRICK)/.test(x.Structure))
  const legalAcres = /^(\d+(?:\.\d+)?) AC LOT /.exec(current.info['LEGAL DESCRIPTION'])
  const size = acres || Number(legalAcres?.[1])
  if (size > 0 || dimensions || paving.length) {
    const lot = defaults(lotFields)
    if (paving.length && paving.every((x) => Number(x['1st Level Sq. Ft.']) > 0))
      lot.paving_area_sqft = paving.reduce((sum, x) => sum + Number(x['1st Level Sq. Ft.']), 0)
    if (size > 0) {
      lot.lot_size_acre = size
      lot.lot_type = size > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    if (dimensions) {
      const a = Number(dimensions[1]),
        b = Number(dimensions[2])
      if (a > 0 && b > 0) {
        lot.lot_width_feet = a
        lot.lot_length_feet = b
      }
    }
    await put('lot', lot, 'current')
  }
  for (const [y, tax] of history) {
    const key = 'tax_' + y
    await emit('tax', key, tax, ...(year === y ? ['current', 'search'] : ['current']))
    await link('property_has_tax', 'property', key)
  }
  const district = optional(current.info['TAX DISTRICT'])
  if (district) {
    await emit(
      'tax_jurisdiction',
      'tax_jurisdiction',
      { jurisdiction_name: district, jurisdiction_type: district === 'County' ? 'County' : null },
      'current',
    )
    await link('tax_has_tax_jurisdiction', 'tax_' + year, 'tax_jurisdiction')
    if (current.homestead) {
      await emit(
        'tax_exemption',
        'tax_exemption',
        { tax_year: year, exemption_type: 'Homestead' },
        'current',
      )
      await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')
    }
  }
  await components(c)
  await ownerLinks(c)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["year-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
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
