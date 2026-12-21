import { load } from 'cheerio'
const reportUrl = 'https://mapwv.gov/Assessment/Detail/'
function check(ok, code) {
  if (!ok) throw new EvidenceError(code)
}
class EvidenceError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
// CLI 2.11 canonicalizes the request path without its trailing slash.
function pid(request) {
  const q = request?.multiValueQueryString,
    id = q?.PID?.[0]
  check(
    request?.method === 'GET' &&
      request.url === reportUrl.slice(0, -1) &&
      Object.keys(request).length === 3 &&
      Array.isArray(q?.PID) &&
      q.PID.length === 1 &&
      Object.keys(q).length === 1 &&
      typeof id === 'string' &&
      /^02\d{2}[0-9A-Z]{4}\d{8}0000$/.test(id),
    'INVALID_REQUEST',
  )
  return id
}
function address(line) {
  const unit =
    / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = {
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    CIRCLE: 'Cir',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    CROSSING: 'Xing',
    SQUARE: 'Sq',
    POINT: 'Pt',
    TRACE: 'Trce',
    RIDGE: 'Rdg',
    PIKE: 'Pike',
    WAY: 'Way',
    RUN: 'Run',
    LOOP: 'Loop',
    WALK: 'Walk',
    PATH: 'Path',
    PASS: 'Pass',
    MEWS: 'Mews',
  }
  const end = words.pop()
  const type =
    types[end] || Object.values(types).find((v) => v.toUpperCase() === end)
  const street = words.join(' ')
  const invalid =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !invalid.test(street) &&
      !words.some((w) => dir.test(w)) &&
      (!unit || (!invalid.test(unit[1]) && !/^0+$/.test(unit[1]))),
    'INVALID_SITUS',
  )
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'WV',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Berkeley',
    country_code: 'US',
  }
}
// Select only the report fields below. The HTML also includes historical owners
// and mailing addresses, which must never be used for site or party facts.
function read(html, id) {
  const $ = load(html)
  const text = (e) => $(e).text().trim().replace(/\s+/g, ' ')
  const labels = (name) =>
    $('td')
      .toArray()
      .filter((e) => !$(e).find('table').length && text(e) === name)
      .map((e) => $(e).next('td')[0])
  function field(name) {
    const cells = labels(name)
    check(
      cells.length === 1 && cells[0],
      {
        'Root PID': 'MISSING_ROOT',
        'Land Use': 'MISSING_USE',
        'Physical Address': 'MISSING_SITE',
        '# of Buildings (Cards)': 'MISSING_COUNT',
      }[name] || 'INVALID_REPORT_FIELD',
    )
    return cells[0]
  }
  function table(header) {
    const tables = $('table')
      .toArray()
      .filter(
        (e) =>
          $(e).children('thead').find('th').toArray().map(text).join('|') ===
          header,
      )
    check(tables.length <= 1, 'DUPLICATE_TABLE')
    if (!tables.length)
      check(
        !$('thead')
          .toArray()
          .some(
            (h) =>
              text($(h).find('th')[0]) === header.split('|')[0] &&
              header.split('|')[0] !== 'Card',
          ),
        'UNEXPECTED_COLUMNS',
      )
    if (!tables.length) return []
    return $(tables[0])
      .children('tbody')
      .children('tr')
      .toArray()
      .map((e) => {
        const cells = $(e).children('td').toArray()
        check(cells.length === header.split('|').length, 'INVALID_ROW_WIDTH')
        return cells
      })
  }
  const root = field('Root PID'),
    gis = [
      id.slice(0, 2),
      id.slice(2, 4),
      id.slice(4, 8),
      id.slice(8, 12),
      id.slice(12, 16),
    ].join('-')
  check(
    text(root) === id &&
      labels('Parcel ID').map(text).join('|') === gis + '|' + gis &&
      labels('County').map(text).join('|') === 'Berkeley|2 - Berkeley',
    'PARCEL_CONFLICT',
  )
  const info = table(
    'Tax Class|Book / Page|Deeded Acres|Calculated Acres|Legal Description',
  )
  check(info.length === 1, 'INVALID_GENERAL_INFORMATION')
  const legal = text(info[0][4]).toUpperCase()
  // One explicit lot or block in the current legal description. No artificial
  // coordinates, no use of the tax district as a survey township.
  function component(label) {
    const hits = [
      ...legal.matchAll(
        new RegExp(
          '\\b(?:' + label + ')\\.? +([0-9]+[A-Z]?|[A-Z])(?= |$)',
          'g',
        ),
      ),
    ]
    if (
      hits.length !== 1 ||
      /^(?:AND |& |TO |THRU |[-+])/.test(
        legal.slice(hits[0].index + hits[0][0].length).trim(),
      )
    )
      return null
    return hits[0][1]
  }
  const location = {
    township: null,
    range: null,
    section: null,
    lot:
      component('LOT|LT') ||
      /^LOTS +([0-9]+-[0-9]+)(?= |$)/.exec(legal)?.[1] ||
      null,
    block: component('BLOCK|BLK'),
  }
  check(location.lot || location.block, 'NO_VERIFIED_LOCATION')
  const physical = field('Physical Address'),
    line = text(physical).toUpperCase()
  const site = address(line)
  const addresses = table('Address|City|State|Zip|Unit|Alternate Unit')
  const exact = addresses.filter((r) => text(r[0]).toUpperCase() === line)
  check(exact.length <= 1, 'AMBIGUOUS_SITE')
  const local = exact[0]
  if (local) {
    const [, city, state, zip, unit, alt] = local.map(text)
    check(
      state === 'WV' &&
        (!unit || unit === site.unit_identifier) &&
        (!alt || alt === 'No Unit' || alt === site.unit_identifier),
      'SITE_CONFLICT',
    )
    if (/^254\d\d$/.test(zip)) site.postal_code = zip
    // E-911 frequently reports abbreviated codes such as MART.
    if (
      /^[A-Z][A-Z '-]{4,}$/.test(city) &&
      !/^(?:UNKNOWN|UNASSIGNED|NO CITY)$/.test(city)
    )
      site.city_name = city
  }
  if (!addresses.length) {
    const inline = field('E-911 Address'),
      full = text(inline).toUpperCase()
    if (full.startsWith(line + ' ')) {
      const match = /^([A-Z][A-Z '-]*) WV (254\d{2})$/.exec(
        full.slice(line.length + 1),
      )
      if (match && /^[A-Z]{2,}$/.test(match[1])) {
        site.postal_code = match[2]
        // The inline locality is not a separately labeled city.
      }
    }
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(info[0][4]),
  }
  const traces = []
  function trace(e, entity, field) {
    const path = []
    for (
      let node = e;
      node?.type === 'tag' && node.name !== 'body';
      node = node.parent
    )
      path.unshift(
        node.name +
          ':nth-of-type(' +
          ($(node).prevAll(node.name).length + 1) +
          ')',
      )
    check(
      $(path.join(' > ')).length === 1 && $(path.join(' > '))[0] === e,
      'UNRESOLVED_CELL',
    )
    traces.push([path.join(' > '), { entity, field }])
  }
  trace(root, 'property', 'parcel_identifier')
  trace(info[0][4], 'property', 'property_legal_description_text')
  for (const k of ['lot', 'block'])
    if (location[k]) trace(info[0][4], 'location', k)
  for (const k of [
    'street_number',
    'street_name',
    'street_pre_directional_text',
    'street_suffix_type',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[k]) trace(physical, 'normalized_address', k)
  if (site.postal_code)
    trace(
      local?.[3] || field('E-911 Address'),
      'normalized_address',
      'postal_code',
    )
  if (site.city_name) trace(local[1], 'normalized_address', 'city_name')
  return {
    text,
    field,
    table,
    root,
    info: info[0],
    property,
    location,
    site,
    traces,
    trace,
  }
}
function checkProvenance(input, archive, c, id) {
  check(
    !archive.assembly &&
      !c.provenance &&
      [archive.request_identifier, input.parcel?.parcel_identifier].every(
        (x) => x == null || x === id,
      ) &&
      (!input.source_http_request || pid(input.source_http_request) === id) &&
      archive.sourceUrl === reportUrl + '?PID=' + id,
    'INVALID_PROVENANCE',
  )
}
function records(
  { table, field, info, text, trace, root, property },
  archive,
  id,
) {
  const items = [{ type: 'parcel', value: { parcel_identifier: id } }]
  trace(root, 'parcel', 'parcel_identifier')
  const acres = text(info[2])
  if (
    /^\d+(?:\.\d+)?$/.test(acres) &&
    Number.isFinite(Number(acres)) &&
    Number(acres) > 0
  ) {
    const lot = empty('lot')
    lot.lot_size_acre = Number(acres)
    lot.lot_type =
      lot.lot_size_acre > 0.25
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre'
    for (const k of ['lot_type', 'lot_size_acre']) trace(info[2], 'lot', k)
    items.push({ type: 'lot', value: lot })
  }
  const use = field('Land Use')
  if (/^\d+ - Residential [1-4] Family$/.test(text(use))) {
    property.property_usage_type = 'Residential'
    trace(use, 'property', 'property_usage_type')
  }
  const cards = table(
    'Card|Year Built|Stories|CG|Architectural Style|Exterior Wall|Basement Type|Square Footage (SFLA)|Building Value',
  )
  const rooms = table(
    'Card|Year Built|Attic|Fuel|Heat System|Heat/AC|Bedrooms|Full Baths|Half Baths|Total Rooms',
  )
  const count = field('# of Buildings (Cards)')
  check(
    /^\d+$/.test(text(count)) &&
      cards.length === Number(text(count)) &&
      rooms.length === cards.length,
    'CARD_COUNT_CONFLICT',
  )
  const seen = new Set()
  for (const card of cards) {
    const key = text(card[0]),
      year = text(card[1]),
      area = text(card[7])
    const detail = rooms.filter((r) => text(r[0]) === key)
    check(
      /^[1-9]\d{0,3}$/.test(key) &&
        !seen.has(key) &&
        detail.length === 1 &&
        text(detail[0][1]) === year,
      'CARD_CONFLICT',
    )
    seen.add(key)
    const one = cards.length === 1
    // Multiple cards do not establish a single structure or aggregate living area.
    if (!one) continue
    if (
      /^\d{4}$/.test(year) &&
      Number(year) > 1600 &&
      Number(year) <= new Date().getUTCFullYear() + 1
    ) {
      property.property_structure_built_year = Number(year)
      trace(card[1], 'property', 'property_structure_built_year')
    }
    if (
      /^(?:\d{1,3}(?:,\d{3})+|\d+)$/.test(area) &&
      Number(area.replaceAll(',', '')) >= 10
    ) {
      property.livable_floor_area = area.replaceAll(',', '')
      trace(card[7], 'property', 'livable_floor_area')
    }
    const style = text(card[4]),
      wall = text(card[5])
    if (style === 'Rowhouse/Townhouse') {
      property.structure_form = 'TownhouseRowhouse'
      trace(card[4], 'property', 'structure_form')
    }
    const structure = empty('structure')
    if (/^[1-9]\d?$/.test(text(card[2]))) {
      structure.number_of_stories = Number(text(card[2]))
      trace(card[2], 'structure', 'number_of_stories')
    }
    if (
      [
        'Colonial',
        'Ranch',
        'Contemporary',
        'Victorian',
        'Tudor',
        'Farmhouse',
      ].includes(style)
    ) {
      structure.architectural_style_type = style
      trace(card[4], 'structure', 'architectural_style_type')
    }
    if (
      [
        'Brick',
        'Stucco',
        'Vinyl Siding',
        'Wood Siding',
        'Concrete Block',
      ].includes(wall)
    ) {
      structure.exterior_wall_material_primary = wall
      trace(card[5], 'structure', 'exterior_wall_material_primary')
    }
    if (Object.values(structure).some((v) => v != null))
      items.push({ type: 'structure', value: structure })
    const utility = empty('utility')
    for (const [i, k, options] of [
      [
        3,
        'heating_fuel_type',
        { Electric: 'Electric', Oil: 'Oil', Propane: 'Propane', Wood: 'Wood' },
      ],
      [
        4,
        'heating_system_type',
        {
          Electric: 'Electric',
          'Heat Pump': 'HeatPump',
          Baseboard: 'Baseboard',
          Radiant: 'Radiant',
        },
      ],
      [5, 'cooling_system_type', { 'Central A/C': 'CentralAir' }],
    ]) {
      const cell = detail[0][i],
        v = text(cell)
      if (Object.hasOwn(options, v)) {
        utility[k] = options[v]
        trace(cell, 'utility', k)
      }
    }
    if (Object.values(utility).some((v) => v != null))
      items.push({ type: 'utility', value: utility })
  }
  return items
}
function empty(type) {
  const fields = {
    lot: [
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
    ],
    structure: [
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
    ],
    utility: [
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
    ],
  }
  return Object.fromEntries(fields[type].map((k) => [k, null]))
}
export async function handler(ctx) {
  const archive = ctx.input.captures,
    c = archive?.captures?.[0]
  if (
    archive?.captures?.length !== 1 ||
    c?.name !== 'report' ||
    c.type !== 'html' ||
    c.path !== 'captures/report.html'
  )
    return ctx.reject('INVALID_CAPTURE_SET')
  if (!ctx.input.capture_documents?.report)
    return ctx.block('EMBED_CAPTURES_REQUIRED')
  let id, data, items
  try {
    id = pid(c.request)
    checkProvenance(ctx.input, archive, c, id)
    data = read(ctx.readCaptureBytes('report').toString(), id)
    items = records(data, archive, id)
  } catch (e) {
    if (e instanceof EvidenceError) return ctx.reject(e.code)
    throw e
  }
  if (!items.length) return ctx.skip('NO_HISTORY_ROWS')
  for (const [selector, target] of data.traces)
    ctx.map('report', selector, target)
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to })
  const emit = async (type, value, name = type) => {
    await ctx.writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await ctx.writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents.report,
  )
  await emit('property', data.property)
  await emit('normalized_address', data.site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', data.location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'WV Real Estate Assessment Data',
    original_url: reportUrl + '?PID=' + id,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  for (const { type, value, name = type } of items) {
    await emit(type, value, name)
    await link('property_has_' + type, 'property', name)
    if (type === 'tax' || type === 'sales_history')
      await link(type + '_has_file', name, 'file')
  }
}
