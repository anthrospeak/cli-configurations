const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid =
  /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(
    ' ',
  )
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
    line,
  )
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(
      (s) =>
        directions.test(s) || !/[A-Z]/.test(s) || /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Montgomery',
    state_code: 'OH',
    country_code: 'US',
  }
}
const url = 'https://gis.mcohio.org/server/rest/services/VantagePoints/AUDGIS_B1/MapServer/7/query'
const where = (pin) => "SDE.mc_parcel_polygon.TAXPINNO='" + pin + "'"
function record(data, pin) {
  const attrs = data.features?.[0]?.attributes
  if (
    !pinPattern.test(pin) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    attrs?.['SDE.mc_parcel_polygon.TAXPINNO'] !== pin ||
    attrs['SDE.WEB_CAMA.PARID'] !== pin
  )
    throw invalidSourceRecord;
  const a = Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.split('.').pop(), clean(v)]))
  const site = address(a.PARLOC)
  const street = [a.LOC_NBR, a.LOC_DIR, a.LOC_STREET, a.LOC_SUFFIX].filter(Boolean).join(' ')
  if (
    street !== a.PARLOC ||
    (a.LOC_FADDRESS && a.LOC_FADDRESS !== street) ||
    (a.K_PID && a.K_PID !== pin) ||
    (a.ADDR_CNT && a.ADDR_CNT !== '1') ||
    (a.LOC_STATE && a.LOC_STATE !== 'OH') ||
    (a.LOC_CITY && (invalid.test(a.LOC_CITY) || !/^[A-Z '-]+$/.test(a.LOC_CITY))) ||
    (a.LOC_ZIP && !/^45\d{3}$/.test(a.LOC_ZIP)) ||
    (a.LOC_ZIP4 && (!a.LOC_ZIP || !/^\d{4}$/.test(a.LOC_ZIP4)))
  )
    throw invalidSourceRecord;
  site.postal_code = a.LOC_ZIP || null
  site.plus_four_postal_code = a.LOC_ZIP4 || null
  site.city_name = a.LOC_CITY || null
  return { a, site }
}
function num(s) {
  if (s == null || s === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(s) || !/\d/.test(s))
    throw Error('Invalid number')
  return Number(s.replace(/[$,]/g, ''))
}

function dateOf(y, m, d) {
  const iso = [y, m, d].join('-')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    iso < '1800-01-01' ||
    iso === '1899-12-30' ||
    iso > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  return iso
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
    await emit('file', 'file_' + name, { name: title, original_url: request.url + '?' + query }, name)
  }
  async function emit(type, key, facts, ...names) {
    await writeJson(key, facts)
    for (const name of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  function link(type, from, to) {
    return writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  }
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('source'))
  const pin = data.features?.[0]?.attributes?.['SDE.mc_parcel_polygon.TAXPINNO']
  const { a, site } = record(data, pin)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    q?.where?.join() !== where(pin) ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'false' ||
    q.f?.join() !== 'json' ||
    Object.keys(q).length !== 4
  )
    throw invalidSourceRecord;
  await document('source', request, 'Montgomery County Auditor GIS ' + pin)
  const propertySources = ['source'],
    addressSources = propertySources
  const legal = clean([a.LEGAL1, a.LEGAL2, a.LEGAL3].join(' '))
  const single = ['510', '511'].includes(a.LUC) && a.CLASS === 'R'
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[a.CLASS]
  const built = num(a.DWEL_YRBLT),
    area = num(a.DWEL_SFLA),
    totalArea = undefined
  if (built && (!Number.isInteger(built) || built < 1700 || built > new Date().getUTCFullYear() + 1))
    throw invalidSourceRecord;
  await emit(
    'property',
    'property',
    {
      parcel_identifier: pin,
      property_type: single ? 'SingleFamily' : 'LandParcel',
      property_legal_description_text: legal || null,
      property_usage_type: usage,
      property_structure_built_year: built || undefined,
      build_status: built ? 'Improved' : undefined,
      livable_floor_area: area ? String(area) : undefined,
      total_area: totalArea ? String(totalArea) : undefined,
    },
    ...propertySources,
  )
  await emit('normalized_address', 'normalized_address', site, ...addressSources)
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    'location',
    { township: null, range: null, section: null, block: null },
    ...addressSources,
  )
  await link('property_has_location', 'property', 'location')
  for (const { name } of captures) await link('property_has_file', 'property', 'file_' + name)
  const landSources = propertySources,
    buildingSources = propertySources,
    ownerSources = propertySources
  const owner = clean(a.OWNER_NAME1 + ' ' + a.OWNER_NAME2)
  const acres = num(a.ACRES) || num(a.ACREAGE),
    sqft = null,
    depth = null,
    width = null
  if (num(a.ACRES) && num(a.ACREAGE) && Math.abs(num(a.ACRES) - num(a.ACREAGE)) > 0.0001)
    throw Error('Conflicting acreage')
  const stories = num(a.DWEL_STORIES),
    style = a.DWEL_STYLE,
    walls = a.DWEL_EXTWALL
  const basement = a.DWEL_BSMT,
    finished = undefined,
    heat = a.DWEL_HEAT,
    fuel = a.DWEL_FUEL
  const rooms = [a.DWEL_RMBED, a.DWEL_FIXBATH, a.DWEL_FIXHALF].map(num)
  await emit('parcel', 'parcel', { parcel_identifier: pin }, ...addressSources)
  await link('property_has_parcel', 'property', 'parcel')
  if (acres || sqft || depth || width) {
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
    if (acres) {
      lot.lot_size_acre = acres
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    lot.lot_area_sqft = sqft || null
    lot.lot_length_feet = depth || null
    lot.lot_width_feet = width || null
    await emit('lot', 'lot', lot, ...landSources)
    await link('property_has_lot', 'property', 'lot')
  }
  const empty = {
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
  async function layout(key, facts, parent) {
    await emit('layout', key, { ...empty, ...facts }, ...buildingSources)
    await link('property_has_layout', 'property', key)
    if (parent) await link('layout_has_layout', 'layout', key)
  }
  if (built || area) {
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
    structure.number_of_stories = stories || undefined
    structure.architectural_style_type =
      { RANCH: 'Ranch', COLONIAL: 'Colonial', TUDOR: 'Tudor' }[style] || null
    structure.exterior_wall_material_primary =
      { BRICK: 'Brick', STUCCO: 'Stucco', VINYL: 'Vinyl Siding' }[walls] || null
    structure.foundation_type =
      {
        FULL: 'Full Basement',
        PART: 'Partial Basement',
        PARTIAL: 'Partial Basement',
        CRAWL: 'Crawl Space',
      }[basement] || null
    if (structure.foundation_type?.includes('Basement')) structure.finished_basement_area = finished
    await emit('structure', 'structure', structure, ...buildingSources)
    await link('property_has_structure', 'property', 'structure')
    await layout('layout', {
      space_type: 'Building',
      space_type_index: '1',
      building_number: 1,
      built_year: built || undefined,
      livable_area_sq_ft: area || undefined,
      total_area_sq_ft: totalArea || undefined,
      is_finished: true,
      is_exterior: false,
    })
    await link('layout_has_structure', 'layout', 'structure')
    let n = 0
    for (const [i, type] of ['Bedroom', 'Full Bathroom', 'Half Bathroom / Powder Room'].entries()) {
      const count = rooms[i]
      if (count == null) continue
      if (!Number.isInteger(count) || count > 100) throw Error('Invalid room count')
      for (let j = 0; j < count; j++)
        await layout(
          'layout_room_' + ++n,
          {
            space_type: type,
            space_type_index: '1.' + n,
            building_number: 1,
            is_finished: true,
            is_exterior: false,
          },
          true,
        )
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
    utility.heating_system_type = /^CENTRAL/.test(heat) ? 'Central' : null
    utility.cooling_system_type = /CENTRAL.*A\/C/.test(heat) ? 'CentralAir' : null
    utility.heating_fuel_type = {
      ELECTRIC: 'Electric',
      OIL: 'Oil',
      PROPANE: 'Propane',
      'NATURAL GAS': 'NaturalGas',
    }[fuel]
    if (Object.values(utility).some(Boolean)) {
      await emit('utility', 'utility', utility, ...buildingSources)
      await link('property_has_utility', 'property', 'utility')
      await link('layout_has_utility', 'layout', 'utility')
    }
  }
  await party(owner, 'property', ownerSources)
  async function party(owner, target, sources) {
    const company = /\b(?:LLC|INC|CORP|LTD|COMPANY)\.?$/.test(owner) && !/\bAND\b| & /.test(owner)
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?(?: (SR|JR))?$/.exec(owner)
    if (company) {
      await emit(
        'company',
        'company_' + target,
        { name: owner, sunbiz_document_number: null },
        ...sources,
      )
      await link('company_has_property', 'company_property', 'property')
    } else if (
      person &&
      !/\b(?:TR|TRUST|TRUSTEE|BANK|CO|ASSOCIATION|ESTATE|HEIRS|AND|OR|ET AL|CITY|STATE|DEPARTMENT|UNITED STATES|SECRETARY|SURV|HOME|HOMES|REALTY|INVESTMENTS|MORTGAGE|PROPERTIES|HOUSING|FUND|FINANCE|GROUP)\b/.test(
        owner,
      )
    ) {
      const title = (s) => s[0] + s.slice(1).toLowerCase()
      await emit(
        'person',
        'person_' + target,
        {
          last_name: title(person[1]),
          first_name: title(person[2]),
          middle_name: person[3] || null,
          prefix_name: null,
          suffix_name: person[4] ? title(person[4]) + '.' : null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        ...sources,
      )
      await link('person_has_property', 'person_property', 'property')
    }
  }
  if (a.SALE_DATE) {
    const [m, d, y] = a.SALE_DATE.split('/')
    await emit('sales_history', 'sales_history', { ownership_transfer_date: dateOf(y, m, d) }, 'source')
    await link('property_has_sales_history', 'property', 'sales_history')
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
