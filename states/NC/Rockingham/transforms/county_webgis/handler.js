const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{5}$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Rockingham',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://www.webgis.net/nc/Rockingham/'
const url = base + 'PropertyCard.php'
function readCard(html, id, load) {
  const $ = load(html)
  const pages = $('pre')
    .toArray()
    .map((e, index) => {
      const page = $(e).text().replace(/\r/g, '')
      const ids = [...page.matchAll(/PARCEL ID\.\.\s*(\S+)/g)]
      if (
        ids.length !== 1 ||
        ids[0][1] !== id ||
        !page.includes('ROCKINGHAM COUNTY') ||
        !page.includes('PROPERTY CARD') ||
        Number(page.match(/PAGE +(\d+)/)?.[1]) !== index + 1
      )
        throw invalidSourceRecord;
      return page
    })
  if (!valid(id) || !pages.length || $('title').text().trim() !== 'Rockingham County NC Property Card')
    throw invalidSourceRecord;
  const pins = pages.map((page) => page.match(/PIN\.\.\. +(\d{4} \d{2} \d{2} \d{4} \d\d)/)?.[1])
  if (!pins[0] || new Set(pins).size !== 1) throw Error('Missing or conflicting card PIN')
  const text = pages.join('\n')
  const year = Number(text.match(/FOR YEAR (\d{4})/)?.[1])
  if (
    !(year >= 1900 && year < 2100) ||
    pages.some((page) => !page.includes('FOR YEAR ' + year)) ||
    !/^PARCEL STATUS\.\.\. ACTIVE\s/m.test(text) ||
    !text.includes('TOTAL PARCEL VALUES----')
  )
    throw invalidSourceRecord;
  const lines = text.split('\n')
  const loc = lines.filter((l) => l.slice(32, 43) === 'LOCATION...')
  if (loc.length !== 1) throw Error('Expected one site location')
  // The situs is printed to the right of owner line 2. The mailing block below is separate.
  const line = clean(loc[0].slice(43, 86))
  const city = clean(loc[0].slice(86))
  if (/\b(?:ETJ|COUNTY|DISTRICT|TWP|RURAL)\b/.test(city)) throw invalidSourceRecord;
  const address = situs(line, '', city)
  for (const l of lines.filter((l) => l.startsWith(' LOCATION #.....'))) {
    const other = clean(l.slice(25, 77))
    // An accessory building can repeat only the street without the house number.
    if (other && other !== line && other !== line.replace(/^\S+ /, ''))
      throw Error('Conflicting improvement site')
  }
  const idx = lines.findIndex((l) => l.slice(32, 43) === 'LEGAL DESC:')
  if (idx < 0) throw Error('Missing legal block')
  const legal = clean(lines[idx].slice(43, 68).padEnd(25, ' ') + lines[idx + 1].slice(44, 75)) || null
  const main = new Set([...text.matchAll(/IMPROVEMENT # +(\d+) +MAJOR IMPR/g)].map((m) => m[1]))
  if (main.size > 1) throw Error('Multiple major improvements')
  const building = main.size
    ? text
        .split(/IMPROVEMENT # +\d+ +MAJOR IMPR[^\n]*/)
        .slice(1)
        .map((s) => s.split(/IMPROVEMENT #/)[0])
        .join('\n')
    : ''
  const property = {
    parcel_identifier: id,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: legal,
  }
  if (/\bLIFE ESTATE\b/.test(legal)) property.ownership_estate_type = 'LifeEstate'
  if (/DESCRIPTION +RESIDENTIAL\b/m.test(text)) property.property_usage_type = 'Residential'
  if (/IMPROVEMENT # +\d+/.test(text)) property.build_status = 'Improved'
  const years = building.match(/ACT\/EFF YR\/AGE\.\. +(\d{4}) +(\d{4})/)
  if (years) {
    if (
      Number(years[1]) < 1600 ||
      Number(years[2]) < 1600 ||
      Number(years[1]) > year ||
      Number(years[2]) > year
    )
      throw invalidSourceRecord;
    property.property_structure_built_year = Number(years[1])
    property.property_effective_built_year = Number(years[2])
  }
  if (/SINGLE FAMILY DWELL/.test(building)) property.number_of_units = 1
  const zones = new Set([...text.matchAll(/^ +\d+ +([A-Z][A-Z0-9-]*) +\d+ +(?:AC|FF) /gm)].map((m) => m[1]))
  if (zones.size === 1) property.zoning = [...zones][0]
  const location = {
    block: legal?.match(/\bBLK +([A-Z0-9]+)/)?.[1] || null,
    lot: legal?.match(/\b(?:LOT +)(\d+)(?= |PB|$)/)?.[1] || null,
    range: null,
    section: null,
    township: clean(text.match(/TOWNSHIP\.\.\. +([^\n]+)/)?.[1]) || null,
  }
  return {
    text,
    lines,
    building,
    year,
    address,
    property,
    location,
    names: [lines.find((l) => l.includes('PARCEL ID..')).slice(0, 32), loc[0].slice(0, 32)],
  }
}
function valuations({ text, year, building }) {
  const total = text.match(
    /TOTAL PARCEL VALUES----[^\n]* (\d{4}) VALUE *\n +FMV\.+ +([\d,]+) +([\d,]+) +([\d,]+) +([\d,]+) *\n +APV\.+ +([\d,]+) +([\d,]+) +([\d,]+) +([\d,]+)/,
  )
  if (!total) throw Error('Missing parcel totals')
  const [prior, land, improvements, fmv, oldFmv, apvLand, apvBuilding, apv, oldApv] = total
    .slice(1)
    .map((v) => Number(v.replace(/,/g, '')))
  if (prior !== year - 1 || land + improvements !== fmv || apvLand + apvBuilding !== apv)
    throw invalidSourceRecord;
  const tax = (
    tax_year,
    property_market_value_amount,
    property_assessed_value_amount,
    property_building_amount = null,
  ) => ({
    tax_year,
    property_market_value_amount,
    property_assessed_value_amount,
    property_building_amount,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  const current = tax(year, fmv, apv, apvBuilding)
  current.property_land_amount = apvLand
  const cost = building.match(/RCN\.\.\. +PCT COMPLETE +100 +x +([\d,]+)/)
  if (cost) current.building_replacement_cost_amount = Number(cost[1].replace(/,/g, ''))
  return oldFmv || oldApv ? [current, tax(prior, oldFmv, oldApv)] : [current]
}
function transfers({ text }) {
  if (text.split('DEED BK/PAGE').length !== 2 || !text.includes('LAND SEGMENTS'))
    throw invalidSourceRecord;
  const body = text
    .split(
      /DEED BK\/PAGE +SALE DATE +SALES INSTRUMENT +DISQUALIFIED +SALE AMOUNT +STAMP AMOUNT +DEED NAME/,
    )[1]
    ?.split(/-+ +LAND SEGMENTS/)[0]
  if (!body) throw Error('Missing sales history')
  const result = []
  for (const row of body.split('\n')) {
    if (!row.trim() || row.startsWith('DEATH STATE:')) continue
    const date = row
      .slice(14, 24)
      .trim()
      .match(/^(\d{1,2})\/(\d\d)\/(\d{4})$/)
    if (!date) throw invalidSourceRecord;
    const type = clean(row.slice(26, 42))
    const reason = clean(row.slice(43, 58))
    if (
      ['SPLIT', '*INVALID', 'PARENT PARCEL', 'PLATBOOK', 'SPLIT/NO SALE'].includes(type) ||
      reason === 'SPLIT/NO SALE'
    )
      continue
    if (
      !/^(?:SALE|DEED|WILL|ESTATE|QUIT CLAIM DEE|TRUSTEES DEED|CORRECTED DEED|WARRANTY DEED|GIFT DEED)$/.test(
        type,
      )
    )
      throw invalidSourceRecord;
    const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2]
    if (
      day <= '1900-01-01' ||
      day >= '2100-01-01' ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw invalidSourceRecord;
    const [book, page] = row.slice(0, 14).trim().split(/ +/)
    const sale = { ownership_transfer_date: day }
    // Stamp amount is a separate column. Do not allocate a multi-parcel price or partial-interest amount.
    const price = row.slice(58, 70).trim()
    if (price && !/^\d{1,3}(?:,\d{3})*$/.test(price)) throw invalidSourceRecord;
    if (
      ['QUALIFIED', 'RELATED BUS OR', 'OTHER'].includes(reason) &&
      !/(?:MULTI|ADDITIONAL|OTHER) PARCEL|MULTIPLE LOTS/.test(row) &&
      Number(price.replace(/,/g, '')) > 0
    )
      sale.purchase_price_amount = Number(price.replace(/,/g, ''))
    const deed =
      reason !== 'CONVERTED' && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
        ? { book, page }
        : null
    result.push({
      sale,
      deed,
      deedName: type === 'DEED' ? clean(row.slice(88)) : null,
    })
  }
  return result.sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
}
async function owners(names, put, link, sale = null) {
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  let i = 0
  for (const name of new Set(names.map((v) => clean(v).replace(/ (?:ET AL|LIFE ESTATE)$/, '')))) {
    if (
      !name ||
      /\b(?:SEE|COMMENTS|UNKNOWN|UNASSIGNED|NULL|NONE|ESTATE|ESATE|LIFE|TRUSTEE|TRUST|HEIRS|ADDITIONAL|NAMES|ET AL|ETAL|ETUX|AND|COUNTY|CITY|CHURCH|TOWN|BANK)\b/.test(
        name,
      )
    )
      continue
    if (/\b(?:INC|LLC|LTD|CORP|COMPANY|LLP|LP)\.?$/.test(name)) {
      const key = await put(
        'company',
        { name, sunbiz_document_number: null },
        'company_' + (sale || 'owner') + '_' + ++i,
      )
      if (sale) await link('sales_history_has_company', sale, key)
      else await link('company_has_property', key, 'property')
      continue
    }
    const m =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: (?!JR\.?$|SR\.?$|II$|III$|IV$)([A-Z][A-Z'-]*)\.?)?(?: (JR|SR|II|III|IV)\.?)?$/.exec(
        name,
      )
    if (
      !m ||
      /\b(?:STATE|FAMILY|REALTY|HOMES|DEVELOPMENT|HOLDINGS|GROUP|PROPERTIES|RENTALS|ASSOCIATES|INVESTMENTS)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + (sale || 'owner') + '_' + ++i,
    )
    if (sale) await link('sales_history_has_person', sale, key)
    else await link('person_has_property', key, 'property')
  }
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = caps[0]?.request
  const id = req?.multiValueQueryString?.pid?.[0]
  if (
    caps.length !== 1 ||
    caps[0].name !== 'card' ||
    !valid(id) ||
    req.url !== url ||
    req.method !== 'GET' ||
    JSON.stringify(req.multiValueQueryString) !== JSON.stringify({ pid: [id] }) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some((v) => v != null && v !== id)
  )
    throw invalidSourceRecord;
  const data = readCard(await readCapture('card'), id, load)
  const { property, address, location, text, building, names } = data
  await writeJson('source_http_request_card', req)
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_card')
    return name
  }
  await put('property', property)
  await put('normalized_address', address)

  await link('property_has_address', 'property', 'normalized_address')
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Rockingham County property card ' + id,
    original_url: url + '?pid=' + id,
  })
  await link('property_has_file', 'property', 'file')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')

  const history = transfers(data)
  await owners(names, put, link)
  const acres = Number(text.match(/TOTAL ACRES\.\. +([\d,.]+)/)?.[1].replace(/,/g, ''))
  const front = text.match(/\bFF FF +([\d.]+) +[^\n]*\n +DPTH\.\. +(\d+)/)
  if (acres > 0 || front) {
    const lot = Object.fromEntries(
      'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues'
        .split(' ')
        .map((k) => [k, null]),
    )
    if (acres > 0) {
      lot.lot_size_acre = acres
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    if (front) {
      if (Number.isInteger(Number(front[1]))) lot.lot_length_feet = Number(front[1])
      lot.lot_width_feet = Number(front[2])
    }
    await put('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const structure = Object.fromEntries(
    'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
      .split(' ')
      .map((k) => [k, null]),
  )
  if (/PD RF01 +GABLE ROOF +100 /.test(building)) structure.roof_design_type = 'Gable'
  if (/PD RF02 +HIP ROOF +100 /.test(building)) structure.roof_design_type = 'Hip'
  if (/PD FN34 +CONTINUOUS WALL BRIC100 /.test(building)) structure.foundation_material = 'Brick'
  if (/PD EX04 +VINYL SIDING +(?:100|50) /.test(building))
    structure.exterior_wall_material_primary = 'Vinyl Siding'
  if (/PD IF01 +INT FINISH DRYWALL +100 /.test(building))
    structure.interior_wall_surface_material_primary = 'Drywall'
  if (/PD IF02 +INT FINISH PLASTER +100 /.test(building))
    structure.interior_wall_surface_material_primary = 'Plaster'
  if (/PD FL03 +SHEET VINYL +100 /.test(building)) structure.flooring_material_primary = 'Sheet Vinyl'
  const floors = new Set([...building.matchAll(/^MA .{56}\s+(\d+\.\d+) /gm)].map((m) => Number(m[1])))
  if (floors.size === 1) structure.number_of_stories = [...floors][0]
  const area = Number(building.match(/MAIN FIN AREA\.\. +([\d,.]+)/)?.[1].replace(/,/g, ''))
  const ground = Number(building.match(/MAIN GROUND SF\.+ +([\d,.]+)/)?.[1].replace(/,/g, ''))
  if (area > 0 && ground === area && Number.isInteger(area) && structure.number_of_stories === 1)
    structure.finished_base_area = area
  async function layout(space_type, size_square_feet, is_finished, name) {
    const room = Object.fromEntries(
      'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality'
        .split(' ')
        .map((k) => [k, null]),
    )
    Object.assign(room, {
      space_type,
      space_type_index: '1',
      size_square_feet,
      is_finished,
      is_exterior: space_type === 'Enclosed Porch',
    })
    await put('layout', room, 'layout_' + name)
    await link('property_has_layout', 'property', 'layout_' + name)
  }
  if (area > 0 && /SINGLE FAMILY DWELL/.test(building)) await layout('Living Area', area, true, 'living')
  // Each card traverse starts at the same origin. An unfinished garage must
  // share a wall with the dwelling before it can be labeled attached.
  function walls(label) {
    const descriptions = building.split(/-+ +TRAVERSE +-+\n/)
    const i = descriptions.findIndex((t) => label.test(t.split('\n').at(-1)))
    if (i < 0 || !descriptions[i + 1]) return []
    const moves = descriptions[i + 1].split(/\n *-+/)[0]
    const edges = []
    let x = 0,
      y = 0
    for (const [, op, dir, feet] of moves.matchAll(/\b([MD]) +([UDLR]) +([\d.]+)/g)) {
      const a = x,
        b = y
      if (dir === 'R') x += Number(feet)
      if (dir === 'L') x -= Number(feet)
      if (dir === 'U') y += Number(feet)
      if (dir === 'D') y -= Number(feet)
      if (op === 'D')
        edges.push(
          x === a ? ['V', x, Math.min(b, y), Math.max(b, y)] : ['H', y, Math.min(a, x), Math.max(a, x)],
        )
    }
    return edges
  }
  const garage = building.match(/^AC AGUD +GAR\/UNFIN\/WITH DOOR +100 +([\d.]+)/m)
  if (garage) {
    const house = walls(/MA \w+ +SFR MAIN AREA/)
    const attached = walls(/AC AGUD +GAR\/UNFIN/).some(([axis, o, l, h]) =>
      house.some(([a, b, c, d]) => axis === a && o === b && Math.max(l, c) < Math.min(h, d)),
    )
    if (attached) await layout('Attached Garage', Number(garage[1]), false, 'garage')
  }
  const porch = building.match(/^AC EPU +ENCLOSED PORCH UNFIN +100 +([\d.]+)/m)
  if (porch) await layout('Enclosed Porch', Number(porch[1]), false, 'porch')
  if (Object.values(structure).some((x) => x != null)) {
    await put('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  if (/AR (?:004 +FORCED HOT AIR & CEN|007 +HEAT PUMP)|PD PL04 +PLUMBING GOOD/.test(building)) {
    const utility = Object.fromEntries(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'
        .split(' ')
        .map((k) => [k, null]),
    )
    if (/AR 004 +FORCED HOT AIR & CEN100 /.test(building)) {
      utility.heating_system_type = 'Central'
      utility.cooling_system_type = 'CentralAir'
    }
    if (/AR 007 +HEAT PUMP +100 /.test(building)) utility.heating_system_type = 'HeatPump'
    if (/PD PL04 +PLUMBING GOOD +100 /.test(building)) utility.plumbing_fixture_quality = 'Good'
    await put('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }

  for (const tax of valuations(data)) {
    const key = await put('tax', tax, 'tax_' + tax.tax_year)
    await link('property_has_tax', 'property', key)
  }

  for (const [i, { sale, deed, deedName }] of history.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + i)

    await link('property_has_sales_history', 'property', key)
    if (deedName && deedName.length < 30) await owners([deedName], put, link, key)
    if (deed) {
      const d = await put('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', key, d)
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
