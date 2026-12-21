import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?:\d{6}-\d|\d{4}-\d{3})-\d{3}-\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^98\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Kitsap',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
const pages = {
  landlocation: 'Land & Location',
  taxdescription: 'Tax Description',
  buildingsimprovements: 'Buildings & Improvements',
}
const base = 'https://psearch.kitsap.gov/pdetails/Details'
function pageRecord($, page, id, previous) {
  validId(id)
  const header = $('main .panel-primary'),
    label = clean(header.find('.panel-heading h3').text())
  const parcel = clean(header.find('.panel-body > h4').text())
  const account = clean(header.find('.panel-body > p.hidden').text())
  const address = header.find('address small')
  if (
    header.length !== 1 ||
    label !== pages[page] ||
    parcel !== 'Parcel #: ' + id ||
    !/^\d+$/.test(account) ||
    address.length !== 1 ||
    $('main address').length !== 1 ||
    address.find('br').length !== 1
  )
    throw invalidSourceRecord;
  const [line, place] = address
    .html()
    .split(/<br\s*\/?>/i)
    .map(clean)
  const region = /^([A-Z .'-]+), WA (98\d{3}(?:-\d{4})?)$/.exec(place)
  if (!region) throw Error('Missing situs city, state or ZIP')
  const record = { id, account, address: site(line, region[1], region[2]) }
  if (previous && JSON.stringify(previous) !== JSON.stringify(record))
    throw invalidSourceRecord;
  return record
}
function cells($, tr) {
  return $(tr)
    .children('td,th')
    .toArray()
    .map((td) => clean($(td).text()))
}
function number(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw))
    throw Error('Invalid numeric field ' + raw)
  const n = Number(raw.replace(/[$,]/g, ''))
  if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER)
    throw Error('Invalid amount')
  return n
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const sources = Object.keys(pages),
    docs = {},
    captures = input.captures.captures
  if (captures.length !== sources.length)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data, key = type, refs = sources) {
    await writeJson(key, data)
    for (const name of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + name,
      )
  }
  async function attach(type, data, key = type, refs = sources) {
    await emit(type, data, key, refs)
    await link('property_has_' + type, 'property', key)
  }
  let record
  for (const page of sources) {
    const req = captures.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== base ||
      req.method !== 'GET' ||
      Object.keys(q || {})
        .sort()
        .join() !== 'page,parcel' ||
      !Array.isArray(q.parcel) ||
      q.parcel.length !== 1 ||
      JSON.stringify(q.page) !== JSON.stringify([page])
    )
      throw invalidSourceRecord;
    const $ = (docs[page] = cheerio.load(await readCapture(page)))
    record = pageRecord($, page, q.parcel[0], record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
  }
  const { id, address } = record
  if (
    input.captures.sourceUrl !==
    base + '?parcel=' + id + '&page=landlocation'
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const land = docs.landlocation
  function fields($, rows) {
    const result = Object.create(null)
    for (const tr of rows.toArray()) {
      const pair = cells($, tr)
      if (pair.length !== 2 || !pair[0] || pair[0] in result)
        throw Error('Ambiguous parcel field ' + pair[0])
      result[pair[0]] = pair[1]
    }
    return result
  }
  const info = fields(
    land,
    land('main table tr').filter(
      (_, tr) =>
        land(tr).children('td').length === 2 &&
        land(tr).find('td:first-child strong').length > 0,
    ),
  )
  const plss = /^SEC (\d+), TWP (\d+), RNG (\d+[EW])\b/.exec(
    info['Sec-Twn-Rng-Qtr'],
  )
  const coords = /^(\d+\.\d+), (-\d+\.\d+)$/.exec(info['Latitude, Longitude'])
  if (
    !plss ||
    !coords ||
    !(
      +coords[1] > 47 &&
      +coords[1] < 48 &&
      +coords[2] > -123.5 &&
      +coords[2] < -122
    )
  )
    throw Error('Missing or conflicting land location')
  const location = {
    section: plss[1],
    township: plss[2],
    range: plss[3],
    latitude: +coords[1],
    longitude: +coords[2],
    lot: info.Lot || null,
    block: info.Block || null,
  }
  if (info.Zoning && !/^(?:N\/A|UNKNOWN|NONE)$/i.test(info.Zoning))
    property.zoning = info.Zoning
  if (/^(?:111|119) - /.test(info['Property Use']))
    property.property_usage_type = 'Residential'
  const legal = docs.taxdescription('main blockquote')
  if (legal.length !== 1 || !clean(legal.text()))
    throw Error('Missing or ambiguous description')
  property.property_legal_description_text = clean(legal.text())
  const plat =
    /^LOT ([\dA-Z]+), (?:BLOCK ([\dA-Z]+), )?([^,]+), AS (?:PER |RECORDED )/.exec(
      property.property_legal_description_text,
    )
  if (
    plat &&
    !/\b(?:EXCEPT|TOGETHER WITH|AND LOT)\b/.test(
      property.property_legal_description_text,
    )
  ) {
    location.lot = plat[1]
    location.block = plat[2] || null
    property.subdivision = plat[3]
  }
  const b = docs.buildingsimprovements
  const homes = b('main table thead h4')
    .toArray()
    .map((h) => {
      const label = /^(Dwelling|Manufactured Home) \(R(\d+)\)$/.exec(
        clean(b(h).text()),
      )
      if (!label) throw Error('Unrecognized building report')
      const table = b(h).closest('table'),
        home = fields(b, table.find('tbody tr'))
      if (!/^(?:18|19|20)\d\d$/.test(home['Year Built']))
        throw invalidSourceRecord;
      const floor = table.next('table')
      const levels = []
      if (
        cells(b, floor.find('thead tr')).join('|') === 'Floor|Area|Finished'
      ) {
        for (const tr of floor.find('tbody tr').toArray()) {
          const [name, area, finished] = cells(b, tr)
          if (
            !name ||
            levels.some((f) => f.name === name) ||
            number(finished) > number(area)
          )
            throw invalidSourceRecord;
          levels.push({ name, area: number(area), finished: number(finished) })
        }
        const [total, area, finished] = cells(b, floor.find('tfoot tr'))
        if (
          total !== 'Total' ||
          number(area) !== levels.reduce((t, f) => t + f.area, 0) ||
          number(finished) !== levels.reduce((t, f) => t + f.finished, 0)
        )
          throw invalidSourceRecord;
      }
      return {
        home,
        levels,
        partialBasement: /partial basement finish/i.test(
          clean(table.parent().text()),
        ),
        year: number(home['Year Built']),
        building: number(label[2]),
        manufactured: label[1] === 'Manufactured Home',
      }
    })
  if (
    !homes.length ||
    new Set(homes.map((h) => h.building)).size !== homes.length
  )
    throw Error('Missing or repeated dwelling')
  // Multiple dwellings share the parcel. Never choose one to represent the others.
  if (homes.length === 1) {
    const { manufactured, home, year } = homes[0]
    property.property_type = manufactured ? 'ManufacturedHome' : 'Building'
    if (manufactured) property.structure_form = 'ManufacturedHousing'
    if (home.Type === 'Townhouse') property.structure_form = 'TownhouseRowhouse'
    property.property_structure_built_year = year
  }
  if (homes.every((h) => h.home['Percent Complete'] === '100'))
    property.build_status = 'Improved'
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  for (const name of sources)
    await attach(
      'file',
      {
        name: 'Kitsap County ' + pages[name] + ' ' + id,
        original_url: base + '?parcel=' + id + '&page=' + name,
      },
      'file_' + name,
      [name],
    )
  // Preserve published land references without requesting external pages.
  for (const [i, a] of land('main a.btn-primary[href]').toArray().entries()) {
    const href = land(a).attr('href'),
      label = clean(land(a).text())
    const plat = href.startsWith('https://psearch.kitsap.gov/PlatsSearch/')
    if (
      plat &&
      href !==
        'https://psearch.kitsap.gov/PlatsSearch/?SearchString=' +
          id.split('-')[0]
    )
      throw invalidSourceRecord;
    if (
      plat ||
      /^https:\/\/www\.kitsap\.gov\/dcd\/Pages\/[A-Za-z0-9_%.-]+\.aspx$/i.test(
        href,
      )
    )
      await attach(
        'file',
        { name: label, original_url: href },
        'file_land_' + i,
        ['landlocation'],
      )
  }
  await attach('location', location, 'location', [
    'landlocation',
    'taxdescription',
  ])
  await attach('parcel', { parcel_identifier: id })
  const size = /^([\d,.]+) \(approx. ([\d,]+) sq\. ft\.\)$/.exec(info.Acres)
  if (!size) throw Error('Missing lot dimensions')
  const acres = number(size[1])
  await attach(
    'lot',
    {
      ...{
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
      },
      lot_size_acre: acres,
      lot_area_sqft: number(size[2]),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      view: info.Waterfront === 'Yes' ? 'Waterfront' : null,
    },
    'lot',
    ['landlocation'],
  )
  const buildingSource = ['buildingsimprovements']
  let index = 0
  async function layout(space_type, building_number, built_year, values) {
    const key = 'layout_' + ++index
    await attach(
      'layout',
      {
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
        space_type,
        space_type_index: String(index),
        building_number,
        built_year,
        ...values,
      },
      key,
      buildingSource,
    )
    return key
  }
  for (const { home, levels, building, year, partialBasement } of homes) {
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
    const roof = home['Roof Material']
    if (['Composition', 'Metal', 'Tile', 'Wood', 'Shingle'].includes(roof))
      structure.roof_material_type = roof
    const wall = {
      'Cement fiber siding': 'Fiber Cement Siding',
      'Vinyl siding': 'Vinyl Siding',
      'Wood siding': 'Wood Siding',
      Brick: 'Brick',
      Stucco: 'Stucco',
    }[home['Exterior Wall']]
    if (wall) structure.exterior_wall_material_primary = wall
    const stories = { 'One story': 1, 'Two story': 2, 'Three story': 3 }[
      home.Type
    ]
    if (stories) structure.number_of_stories = stories
    const heat = {
      'Heat pump': 'HeatPump',
      Baseboard: 'Baseboard',
      'Gas furnace': 'GasFurnace',
      'Electric furnace': 'ElectricFurnace',
      Radiant: 'Radiant',
    }[home.Heating || home.Heat]
    const utility = {
      cooling_system_type: null,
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
      heating_system_type: heat || null,
    }
    let buildingKey
    if (levels.length && !partialBasement) {
      const area = levels.reduce((t, f) => t + f.area, 0),
        finished = levels.reduce((t, f) => t + f.finished, 0)
      if (area === finished || finished === 0)
        buildingKey = await layout('Building', building, year, {
          total_area_sq_ft: area,
          is_exterior: false,
          is_finished: area === finished,
        })
    }
    for (const level of levels) {
      const { name, area, finished } = level
      // The numeric floor grid can show zero despite a partial finish note.
      if (name === 'B' && partialBasement) continue
      if (name === '1.0') {
        structure.finished_base_area = finished
        structure.unfinished_base_area = area - finished
      }
      if (name === 'B') {
        structure.finished_basement_area = finished
        structure.unfinished_basement_area = area - finished
      }
      if (/^[2-9]\.0$/.test(name))
        structure.finished_upper_story_area =
          (structure.finished_upper_story_area || 0) + finished
      const kind = {
        B: 'Basement',
        '1.0': 'First Floor',
        '2.0': 'Second Floor',
        '3.0': 'Third Floor',
        '4.0': 'Fourth Floor',
        A: 'Attic',
      }[name]
      if (kind && (finished === area || finished === 0))
        await layout(kind, building, year, {
          size_square_feet: area,
          is_exterior: false,
          is_finished: finished === area,
        })
    }
    // Occupied room types are interior finished spaces. Combined full/three-quarter totals cannot be split.
    for (const [label, kind] of [
      ['Bedrooms', 'Bedroom'],
      ['Half Baths', 'Half Bathroom / Powder Room'],
    ]) {
      if (!home[label]) continue
      const count = number(home[label])
      if (!Number.isInteger(count) || count > 100)
        throw Error('Invalid room count')
      for (let i = 0; i < count; i++)
        await layout(kind, building, year, {
          is_exterior: false,
          is_finished: true,
        })
    }
    for (const [type, data] of [
      ['structure', structure],
      ['utility', utility],
    ]) {
      if (!Object.values(data).some((x) => x != null)) continue
      const key = type + '_' + building
      if (homes.length === 1) await attach(type, data, key, buildingSource)
      else if (buildingKey) {
        await emit(type, data, key, buildingSource)
        await link('layout_has_' + type, buildingKey, key)
      }
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
