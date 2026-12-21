const modes = ['profileall', 'valuesall', 'sales', 'land', 'residential', 'oby', 'commercial']
const url = 'https://taxdata.nashcountync.gov/datalets/datalet.aspx'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000000|999999)\d{6}$/.test(id)
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const out = Object.create(null)
  table.find('tr').each((_, r) => {
    const label = $(r).children('td.DataletSideHeading'),
      cells = $(r).children('td.DataletData')
    if (!label.length && !cells.length && !clean($(r).text())) return
    const k = clean(label.text())
    if (!k || label.length !== 1 || cells.length !== 1 || k in out)
      throw Error('Ambiguous ' + name + ' field ' + k)
    out[k] = clean(cells.text())
  })
  return out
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
    /^0+$/.test(unit) ||
    /^(?:N A|UNAVAILABLE|NOT APPLICABLE|NOT ASSIGNED|NO CITY|N\/A|UNINCORPORATED)$/.test(city) ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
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
    /\b\d+\b/.test(name) ||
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
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function situs(p) {
  if (
    !/^\d{12}[A-Z]?$/.test(p.PIN) ||
    !Object.hasOwn(p, 'Unit') ||
    !/^27\d{3}/.test(p['Zip Code']) ||
    !p.City ||
    !p['Physical Address']
  )
    throw invalidSourceRecord;
  return {
    ...address(p['Physical Address'], p.City, 'NC', p['Zip Code'], p.Unit),
    county_name: 'Nash',
  }
}
function verify($, id, mode, year, n) {
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Nash County, NC - Tax Search') ||
    clean($('td.DataletHeaderTop[align=left][colspan="2"]').text()) !== 'PARID: ' + id ||
    /withheld|protected by request|test parcel/i.test($('.holder,td.DataletHeaderBottom').text())
  )
    throw invalidSourceRecord;
  for (const [key, value] of Object.entries({
    hdJur: '064',
    hdTaxYear: year,
    hdMode: mode.toUpperCase(),
    hdPin: id,
    hdXPin: id,
    hdCard: String(n),
  })) {
    const field = $('input[id="' + key + '"]')
    if (field.length !== 1 || field.attr('value') !== value) throw Error('Inconsistent Nash ' + key)
  }
  if (mode === 'profileall') situs(fields($, 'Parcel'))
}
// Follow only the next card link on this parcel's own datalet.
function next($, mode, id, year, n) {
  const anchors = $('a.NavArrows[title="next page"]')
  const counts = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (counts.length > 1 || anchors.length > 1 || (!counts.length && (n > 1 || anchors.length)))
    throw Error('Ambiguous card navigation')
  if (!counts.length) return null
  const [, page, count] = counts[0]
  if (+page !== n || +count < n || +count > 80 || Boolean(anchors.length) !== n < +count)
    throw Error('Incomplete card sequence')
  if (!anchors.length) return null
  const href = anchors.attr('href') || ''
  const m =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=064&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      href,
    )
  if (!m || m[1] !== mode || m[2] !== id || m[3] !== year || +m[4] !== n + 1 || m[5] !== m[7])
    throw invalidSourceRecord;
  return { jur: ['064'], taxyr: [year], card: [m[4]], item: [m[5]], State: [m[6]], items: [m[7]] }
}
function grid($, name, headers) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or repeated ' + name)
  const rows = []
  table.find('tr').each((_, r) => {
    const cells = $(r)
      .children('td')
      .toArray()
      .map((td) => clean($(td).text()))
    if (cells.length === 0 || !cells.some(Boolean)) return
    if (cells.length !== headers.length) throw Error('Unexpected ' + name + ' columns')
    rows.push(cells)
  })
  if (rows.shift()?.join('|') !== headers.join('|')) throw invalidSourceRecord;
  return rows.map((cells) => Object.fromEntries(headers.map((k, i) => [k, cells[i]])))
}
import * as cheerio from 'cheerio'
function money(v) {
  if (!/^\$(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?|\.00)$/.test(v || '')) throw Error('Invalid amount')
  return Number(v.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, ...keys) {
    await writeJson(name, value)
    for (const k of keys) await link(type + '_has_source_http_request', name, 'source_http_request_' + k)
  }
  const captures = input.captures.captures,
    records = {}
  let id,
    year,
    total = 0
  for (const mode of modes) {
    records[mode] = []
    let extra = {},
      expected
    for (let n = 1; extra; n++) {
      const key = mode + (n === 1 ? '' : n)
      const req = captures.find((c) => c.name === key)?.request,
        q = req?.multiValueQueryString
      id ??= q?.pin?.[0]
      const query = { mode: [mode], UseSearch: ['no'], pin: [id], ...extra }
      if (
        req?.url !== url ||
        req.method !== 'GET' ||
        Object.keys(q).length !== Object.keys(query).length ||
        Object.keys(query).some((k) => JSON.stringify(q[k]) !== JSON.stringify(query[k]))
      )
        throw Error('Missing or conflicting request ' + key)
      const $ = cheerio.load(await readCapture(key))
      year ??= $('#hdTaxYear').attr('value')
      verify($, id, mode, year, n)
      extra = next($, mode, id, year, n)
      const count = Number(/\b\d+ of (\d+)\b/.exec(clean($('.holder').text()))?.[1] || 1)
      expected ??= count
      if (count !== expected) throw Error('Changing card count')
      records[mode].push({ key, $ })
      total++
      const source = 'source_http_request_' + key
      await writeJson(source, req)
      const doc = input.capture_documents?.[key]
      if (doc) await link('source_http_request_has_source_document', source, doc)
      const original_url =
        url +
        '?' +
        Object.entries(q)
          .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
          .join('&')
      await entity(
        'file',
        'file_' + key,
        { name: 'Nash County NC ' + id + ' ' + key, original_url },
        key,
      )
    }
  }
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  if (total !== captures.length) throw invalidSourceRecord;
  const profile = records.profileall[0].$,
    p = fields(profile, 'Parcel'),
    legal = fields(profile, 'Legal')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal['Legal Description'] || null,

    subdivision: legal['Sub Name'] || null,
  }
  if (p.Class === 'A-A') property.property_usage_type = 'Agricultural'
  if (p.Class === 'D-D') property.property_usage_type = 'Residential'
  const loc = {
    block: legal.Block || /\bBLK ([A-Z0-9-]+)\b/.exec(legal['Legal Description'])?.[1] || null,
    township: null,
    range: null,
    section: null,
    lot: legal['Lot No.'] || null,
  }
  const propertySources = ['profileall']
  const home = records.residential[0].$
  const r = clean(home('.holder').text()) === '-- No Data --' ? null : fields(home, 'Residential')
  if (r) {
    if (r.Card !== '1' || r.LUC.split('-')[0] !== p['Land Use Code'].split('-')[0])
      throw Error('Conflicting residential card')
    for (const card of records.residential.slice(1))
      if (JSON.stringify(fields(card.$, 'Residential')) !== JSON.stringify(r))
        throw Error('Multiple or conflicting dwellings')
    for (const [col, key] of [
      ['Year Built', 'property_structure_built_year'],
      ['Effective Year Built', 'property_effective_built_year'],
    ]) {
      if (!r[col]) continue
      if (!/^\d{4}$/.test(r[col]) || +r[col] < 1700 || +r[col] > +year)
        throw invalidSourceRecord;
      property[key] = +r[col]
    }
    if (r['Year Built'] && r['Living Area']) property.build_status = 'Improved'
    if (r['Living Area'] && /^\d[\d,]+$/.test(r['Living Area']))
      property.livable_floor_area = r['Living Area'].replace(/,/g, '')
    property.property_type = 'Building'
    propertySources.push('residential')
  }

  if (records.commercial.some(({ $ }) => clean($('.holder').text()) !== '-- No Data --'))
    throw Error('Commercial or mixed-use card requires separate review')
  await entity('normalized_address', 'normalized_address', situs(p), 'profileall')
  await entity('property', 'property', property, ...propertySources)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', 'location', loc, 'profileall')
  await link('property_has_location', 'property', 'location')
  for (const c of captures) await link('property_has_file', 'property', 'file_' + c.name)
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'profileall')
  await link('property_has_parcel', 'property', 'parcel')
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
  if (!(Number(p.Acres) > 0)) throw Error('Invalid acreage')
  lot.lot_size_acre = Number(p.Acres)
  lot.lot_area_sqft = Math.round(lot.lot_size_acre * 43560)
  const dims = /^([1-9]\d*) - ([1-9]\d*) - ([1-9]\d*)$/.exec(p['Frontage Width and Depth'])
  if (dims && dims[1] === dims[2]) {
    lot.lot_width_feet = +dims[2]
    lot.lot_length_feet = +dims[3]
  }

  const lines = records.land.map(({ $ }) => fields($, 'Land'))
  const totalArea = lines.reduce((sum, row) => sum + Number(row['Square Feet'].replace(/,/g, '')), 0)
  const totalAcres = lines.reduce((sum, row) => sum + Number(row.Acres), 0)
  if (!Number.isFinite(totalAcres) || Math.abs(totalAcres - lot.lot_size_acre) > 0.01)
    throw invalidSourceRecord;
  if (totalArea > 0 && Math.abs(totalArea - lot.lot_area_sqft) <= lines.length)
    lot.lot_area_sqft = totalArea
  lot.lot_type =
    lot.lot_size_acre > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  const paving = [],
    fences = [],
    garages = []
  for (const { key, $ } of records.oby) {
    if (clean($('.holder').text()) === '-- No Data --') continue
    const items = grid($, 'OBY', ['Card', 'Desc', 'Grade', 'Width', 'Length', 'Area'])
    for (const { Desc, Area, Card } of items) {
      if (Desc === '1-Unfin Frame Gar' && Card === '1')
        garages.push({ key, area: Number(Area.replace(/,/g, '')) })
      if (Desc === '18-Wood Fence') fences.push(key)
      const material = /^\d+-(Concrete|Asphalt) Paving$/.exec(Desc)?.[1]
      if (material) paving.push([key, material])
    }
  }
  if (fences.length) lot.fencing_type = 'Wood'
  if (new Set(paving.map(([key, m]) => m)).size === 1) lot.paving_type = paving[0][1]
  await entity(
    'lot',
    'lot',
    lot,
    'profileall',
    ...records.land.map((x) => x.key),
    ...new Set([...fences, ...paving.map(([k]) => k)]),
  )
  await link('property_has_lot', 'property', 'lot')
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
  const features = p['Util1/Util2/Util3'].split('/').map((x) => clean(x).replace(/^\d+-/, ''))
  if (features.includes('Electric')) utility.public_utility_type = 'ElectricityAvailable'
  if (features.includes('Well')) utility.water_source_type = 'Well'
  if (features.includes('Septic')) utility.sewer_type = 'Septic'
  if (features.includes('Public Water') || features.includes('All Public'))
    utility.water_source_type = 'Public'
  if (features.includes('Public Sewer') || features.includes('All Public')) utility.sewer_type = 'Public'
  const fuel = r?.['Heating Fuel Type']?.replace(/^\d+-/, '')
  if (fuel === 'Gas') utility.heating_system_type = 'Gas'
  if (['Electric', 'Wood', 'Oil', 'Propane', 'Kerosene'].includes(fuel)) utility.heating_fuel_type = fuel
  if (Object.values(utility).some(Boolean)) {
    await entity('utility', 'utility', utility, 'profileall', ...(fuel ? ['residential'] : []))
    await link('property_has_utility', 'property', 'utility')
  }
  if (r) {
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
    if (/^[1-9](?:\.\d+)?$/.test(r.Stories)) structure.number_of_stories = Number(r.Stories)

    if (r.Style === '6-COLONIAL') structure.architectural_style_type = 'Colonial'
    if (r.Style === '5-CONTEMPORARY') structure.architectural_style_type = 'Contemporary'
    if (r.Basement === '2-CRAWL') structure.foundation_type = 'Crawl Space'
    if (Object.values(structure).some(Boolean)) {
      await entity('structure', 'structure', structure, 'residential')
      await link('property_has_structure', 'property', 'structure')
    }
    let index = 0
    async function space(space_type, key, size_square_feet = null, finished = null) {
      const layout = {
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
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
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      }

      Object.assign(layout, {
        space_type,
        building_number: Number(r.Card),
        space_type_index: String(++index),
        size_square_feet,
        is_finished: finished,
        is_exterior: false,
      })
      await entity('layout', 'layout_' + index, layout, key)
      await link('property_has_layout', 'property', 'layout_' + index)
    }
    // Layout requires an explicit finish status. Keep room counts and uncoded additions in the captures.
    for (const { key, area } of garages)
      await space('Detached Garage', key, area > 0 ? area : null, false)
    const numbers = new Set()
    for (const { key, $ } of records.residential) {
      if (!$('table[id="Addition Details"]').length) continue
      const a = fields($, 'Addition Details')
      if (a.Card !== r.Card || numbers.has(a['Addition Number'])) throw Error('Conflicting addition')
      numbers.add(a['Addition Number'])
      const type = { '80-FINISH FR GARAGE': 'Attached Garage' }[a.First]
      if (!type || [a.Lower, a.Second, a.Third].some((x) => x && x !== '-')) continue
      const area = Number(a.Area.replace(/,/g, ''))
      await space(type, key, area > 0 ? area : null, true)
    }
  }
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
      /\b(PTSH|PART|LTD|BANK|CHURCH|COUNTY|TOWN|REALTY|HOLDINGS|PROPERTIES|ASSOCIATES|MORTGAGE|CONSTRUCTION)\b/.test(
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
  const owners = fields(profile, 'Owner Details')
  const parties = owners['Owner 2'] ? [] : [party(owners['Owner 1'])].filter(Boolean)
  const postal = owners['City/State/Zip']?.split('/')
  let mail
  if (
    parties.length &&
    !owners['In Care Of'] &&
    postal?.length === 3 &&
    (postal[1] !== 'NC' || /^2[78]/.test(postal[2]))
  ) {
    try {
      mail = address(owners['Mailing Address'], ...postal, '')
    } catch {}
    if (mail) await entity('normalized_address', 'normalized_address_mail', mail, 'profileall')
  }
  for (const [i, [type, facts]] of parties.entries()) {
    const name = type + '_owner_' + i
    await entity(type, name, facts, 'profileall')
    await link(type + '_has_property', name, 'property')
    if (mail) await link(type + '_has_mailing_address', name, 'normalized_address_mail')
  }
  const values = records.valuesall[0].$
  const current = fields(values, 'Values')
  const prior = grid(values, 'Prior Year Assessments', [
    'Tax Year',
    'Land Value',
    'OBY Value',
    'Building Value',
    'Total Value',
  ])
  function assessment(row, y) {
    const land = money(row['Land Value']),
      building = money(row['Building Value']),
      other = money(row['OBY Value']),
      sum = money(row['Total Value'])
    if (land + building + other !== sum) throw Error('Conflicting assessment total')
    return {
      tax_year: y,
      property_land_amount: land,
      property_building_amount: building + other,
      property_assessed_value_amount: sum,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
  }
  const now = assessment(current, +year)
  now.property_taxable_value_amount = money(current['Total Taxable Value'])
  if (
    now.property_assessed_value_amount - money(current['Deferred Value']) !==
    now.property_taxable_value_amount
  )
    throw Error('Conflicting taxable value')

  const assessments = new Map()
  for (const row of prior) {
    const y = row['Tax Year']
    if (!/^(?:19|20)\d{2}$/.test(y) || +y > +year || assessments.has(y))
      throw invalidSourceRecord;
    if (
      y === year &&
      ['Land Value', 'OBY Value', 'Building Value', 'Total Value'].some(
        (k) => money(current[k]) !== money(row[k]),
      )
    )
      throw invalidSourceRecord;
    assessments.set(y, assessment(row, +y))
  }
  assessments.set(year, now)
  for (const a of assessments.values()) {
    const key = 'tax_' + a.tax_year
    await entity('tax', key, a, 'valuesall')
    await link('property_has_tax', 'property', key)
  }

  // Read the year from both displays. The detail pane prints three trailing digits, e.g. 013.
  const columns = ['Sale Date', 'Sale Price', 'Current Owner', 'Seller', 'Book', 'Page']
  const summary = grid(records.sales[0].$, 'Sales', columns)
  if (!summary.length || summary.length !== records.sales.length)
    throw invalidSourceRecord;
  let previous
  const seen = new Set()
  for (const [i, { key, $ }] of records.sales.entries()) {
    if (JSON.stringify(grid($, 'Sales', columns)) !== JSON.stringify(summary))
      throw invalidSourceRecord;
    const d = fields($, 'Sale Details')
    const row = summary[summary.length - 1 - i]
    const stamp = /^(\d\d)-([A-Z]{3})-(\d\d)$/.exec(row['Sale Date'])
    const detail = /^(\d\d)-(\d\d)-(\d{3,4})$/.exec(d['Sale Date'])
    if (!stamp || !detail) throw Error('Incomplete sale date')
    const y =
      detail[3].length === 4
        ? Number(detail[3])
        : (detail[3][0] === '9' ? 1000 : 2000) + Number(detail[3])
    const iso = y + '-' + detail[1] + '-' + detail[2]
    if (
      y < 1901 ||
      y > +year ||
      iso === '1970-01-01' ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      String(y).slice(-2) !== stamp[3] ||
      detail[2] !== stamp[1] ||
      'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[Number(detail[1]) - 1] !== stamp[2]
    )
      throw invalidSourceRecord;
    if (previous && iso > previous) throw Error('Unordered transfer history')
    previous = iso
    const amount = money(d['Sale Price'])
    if (
      amount !== money(row['Sale Price']) ||
      row.Seller !== d.Seller ||
      row['Current Owner'] !== d['Current Owner'] ||
      seen.has(JSON.stringify(row))
    )
      throw invalidSourceRecord;
    seen.add(JSON.stringify(row))
    const latest = i === 0
    const book = row.Book + '/' + row.Page
    const deedRef = legal['Deed Book/Page'].replace(/\s/g, '')
    if (latest && deedRef && deedRef !== '/' && deedRef !== book)
      throw Error('Conflicting deed references')
    const sale = { ownership_transfer_date: iso }
    if (
      amount > 0 &&
      !d['Sale Flag'] &&
      ['0-Valid', '5-Family Relation Sale', '19-Change After Sale', '99-Deed Stamps'].includes(
        d['Sale Validity'],
      ) &&
      ['', 'LAND & BUILDING', 'LAND ONLY'].includes(d['Sale Type'])
    )
      sale.purchase_price_amount = amount
    const ref = 'sales_history_' + i
    await entity('sales_history', ref, sale, key)
    await link('property_has_sales_history', 'property', ref)
    const deed = {}
    if (/^\d+\/\d+$/.test(book)) [deed.book, deed.page] = book.split('/')
    if (d['Instrument #'] && /^[A-Z0-9-]+$/.test(d['Instrument #']) && !/^0+$/.test(d['Instrument #']))
      deed.instrument_number = d['Instrument #']
    if (Object.keys(deed).length) {
      const name = 'deed_' + i
      await entity('deed', name, deed, key)
      await link('sales_history_has_deed', ref, name)
      await link('deed_has_file', name, 'file_' + key)
    }
    for (const [j, v] of [...new Set([d['Current Owner'], d.Seller])].entries()) {
      const partyData = party(v)
      if (!partyData) continue
      const [type, facts] = partyData,
        name = type + '_sale_' + i + '_' + j
      await entity(type, name, facts, key)
      await link('sales_history_has_' + type, ref, name)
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
