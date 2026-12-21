const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const root = 'https://gis.lincolncountync.gov/server/rest/services/Tax/'
const main = 'Server_TaxParcelViewerSP/MapServer/0'
const validPin = (x) => typeof x === 'string' && /^[1-9]\d{9}(?:\d{3})?$/.test(x)
function spec(path, where, count = false) {
  return {
    method: 'GET',
    url: root + path + '/query',
    multiValueQueryString: {
      where: [where],
      f: ['json'],
      ...(count
        ? { returnCountOnly: ['true'] }
        : { outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'] }),
    },
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
async function load(id, read) {
  const filter = "PIN = '" + id + "'"
  const data = await read('parcel', spec(main, filter))
  const list = rows(data),
    p = list[0]
  if (
    list.length !== 1 ||
    p.PIN !== id ||
    !/^(?!0+$)\d{5,6}$/.test(p.AKPAR_) ||
    p.PARCELID !== p.AKPAR_ ||
    p.SUBPAR !== 'No' ||
    !['YES', 'NO'].includes(p.VACANT)
  )
    throw invalidSourceRecord;
  const site = address(p.PHYSICALADDR)
  if (String(p.STREETNUM) !== site.street_number || clean(p.STREETNAME) !== site.street_name)
    throw invalidSourceRecord;
  const result = { p, site, data }
  if (
    !Number.isInteger(p.TAXYEAR) ||
    p.TAXYEAR < 1900 ||
    p.TAXYEAR > 2099 ||
    ![p.LANDVALUE, p.IMPROVALUE, p.TOTALVALUE].every((x) => Number.isFinite(x) && x >= 0) ||
    p.LANDVALUE + p.IMPROVALUE !== p.TOTALVALUE
  )
    throw Error('Missing tax year or inconsistent market values')
  result.tax = {
    tax_year: p.TAXYEAR,
    property_land_amount: p.LANDVALUE,
    property_building_amount: p.IMPROVALUE,
    property_market_value_amount: p.TOTALVALUE,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // The card's Sales History table also contains conversion, split and combination events.
  const table = 'LandReport/MapServer/13'
  const history = rows(await read('history', spec(table, filter)))
  result.sales = []
  for (const a of history) {
    if (a.PIN !== id || a.AMPAR !== p.AKPAR_ || a.AKPAR_ !== p.AKPAR_)
      throw invalidSourceRecord;
    if (/^(CNV|CVT|SPL|CMB)$/.test(a.AMSALI)) continue
    const date = String(a.AMDTSL).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date <= '1900-01-01' ||
      date >= '2100-01-01' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const facts = { ownership_transfer_date: date }
    const book = clean(a.AMDBOK),
      page = clean(a.AMDPGE)
    let proof
    // Count references to this deed in the same sales table, without loading other parcels.
    if (
      a.AMSLAM > 0 &&
      Number.isFinite(a.AMSLAM) &&
      [book, page].every((x) => /^[1-9]\d*$/.test(x)) &&
      !/MULTI|MULTIPLE|PARCELS|TRACTS/.test(clean(a.AMDNAM))
    ) {
      proof = 'references' + (result.sales.length + 1)
      const refs = await read(
        proof,
        spec(table, "AMDBOK = '" + book + "' AND AMDPGE = '" + page + "'", true),
      )
      if (
        refs.error ||
        refs.exceededTransferLimit ||
        !Number.isSafeInteger(refs.count) ||
        refs.count < 1
      )
        throw Error('Invalid deed count')
      if (refs.count === 1) facts.purchase_price_amount = a.AMSLAM
    }
    result.sales.push({ a, book, page, facts, proof })
  }
  result.sales.sort((x, y) => y.a.AMDTSL - x.a.AMDTSL)
  const tables = 'Server_Tables/MapServer/'
  for (const [key, layer, category] of [
    ['major', '8', 'MA'],
    ['misc', '9', 'MS'],
  ]) {
    const items = rows(await read(key, spec(tables + layer, "AGPAR_ = '" + p.AKPAR_ + "'")))
    for (const b of items) {
      if (
        b.AGPAR_ !== p.AKPAR_ ||
        b.AHPAR_ !== p.AKPAR_ ||
        b.AGYEAR !== p.TAXYEAR ||
        b.AHYEAR !== p.TAXYEAR ||
        b.AGIMNM !== b.AHIMNM ||
        b.AGCPTY !== category
      )
        throw Error('Conflicting improvement record')
      if (b.AHPST_ > 0) {
        const street = [b.AHPST_, b.AHPSSX, b.AHPDIR, b.AHPSTN, b.AHPSTP, b.AHPDSX]
          .filter((x) => clean(x))
          .join(' ')
        if (clean(street) !== clean(p.PHYSICALADDR)) throw invalidSourceRecord;
      }
    }
    result[key] = items
  }
  if (!/^\d+$/.test(p.OWNERID)) throw Error('Invalid owner account')
  result.names = rows(await read('names', spec(tables + '6', "TNTXID = '" + p.OWNERID + "'")))
  if (result.names.some((x) => x.TNTXID !== p.OWNERID)) throw Error('Conflicting additional owner')
  return result
}
const emptyStructure = {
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
const emptyLayout = {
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
const emptyUtility = {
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
const emptyPerson = {
  birth_date: null,
  first_name: null,
  last_name: null,
  middle_name: null,
  prefix_name: null,
  suffix_name: null,
  us_citizenship_status: null,
  veteran_status: null,
}
const emptyLot = {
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const get = (name) => caps.find((x) => x.name === name)?.request
  const id = /^PIN = '(\d+)'$/.exec(get('parcel')?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !validPin(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const r = get(name),
      q = r?.multiValueQueryString,
      want = expected.multiValueQueryString
    if (
      used.has(name) ||
      r?.method !== 'GET' ||
      r.url !== expected.url ||
      Object.keys(q || {}).length !== Object.keys(want).length ||
      Object.keys(want).some((k) => JSON.stringify(want[k]) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected GIS capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, r)
    return JSON.parse(await readCapture(name))
  })
  if (caps.length !== used.size) throw Error('Unexpected evidence')
  const { p, site } = record
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const cite = (type, key, name) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.TYPE) || null,
    property_type: p.VACANT === 'YES' ? 'LandParcel' : 'Building',
  }
  if (clean(p.SBDIVN)) prop.subdivision = clean(p.SBDIVN)
  if (clean(p.ZONING)) prop.zoning = clean(p.ZONING)
  const use = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.AKRDC6)]
  if (use) prop.property_usage_type = use
  if (record.major.length === 1) {
    const b = record.major[0]
    if (p.VACANT === 'YES') throw Error('Vacancy conflicts with major improvement')
    if (b.AHCOMP === 100) prop.build_status = 'Improved'
    if (b.AHCOMP > 0 && b.AHCOMP < 100) prop.build_status = 'UnderConstruction'
    if (Number.isInteger(b.AHACYR) && b.AHACYR > 1600 && b.AHACYR <= p.TAXYEAR)
      prop.property_structure_built_year = b.AHACYR
    if (b.AHDESC === 'MODULAR HOME') prop.structure_form = 'Modular'
  }

  await put('property', prop)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    township: clean(p.TOWNSHIP) || null,
    lot: clean(p.LOTS) || null,
    block: null,
    section: null,
    range: null,
  }
  if (location.township || location.lot) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('file', {
    name: 'Lincoln County Summary Property Record Card ' + p.AKPAR_,
    original_url:
      'https://gis.lincolncountync.gov/taxparcelviewer/assets/Lincoln/PropertyReport.htm?' + p.AKPAR_,
  })
  await link('property_has_file', 'property', 'file')
  await put('tax', record.tax)
  await link('property_has_tax', 'property', 'tax')
  await cite('property', 'property', 'history')
  for (const [i, { a, book, page, facts, proof }] of record.sales.entries()) {
    const key = await put('sales_history', facts, 'history', 'sales_history_' + (i + 1))
    if (proof) await cite('sales_history', key, proof)
    await link('property_has_sales_history', 'property', key)
    if (book && page && !/^0+$/.test(book) && !/^0+$/.test(page)) {
      const deed = { book, page }
      const kind = { WD: 'Warranty Deed', SWD: 'Special Warranty Deed', QCD: 'Quitclaim Deed' }[a.AMSALI]
      if (kind) deed.deed_type = kind
      const d = await put('deed', deed, 'history', 'deed_' + (i + 1))
      await link('sales_history_has_deed', key, d)
    }
  }
  for (const name of ['major', 'misc', 'names']) await cite('property', 'property', name)
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = record.data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const pts = rings[0]
    if (
      record.data.spatialReference?.wkid !== 4326 ||
      pts.length < 4 ||
      JSON.stringify(pts[0]) !== JSON.stringify(pts.at(-1)) ||
      pts.some(
        ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
      )
    )
      throw invalidSourceRecord;
    await put('geometry', { polygon: pts.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.ACRE > 0 ? p.ACRE : p.MAPPEDACRE
  const sqft = Math.round(p['SHAPE.STArea()'])
  if (acres > 0 || sqft > 0) {
    const lot = {
      ...emptyLot,
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? sqft : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    }
    const paving = new Set(
      record.misc.map((b) => b.AHDESC).filter((x) => /^(ASPHALT|CONCRETE|GRAVEL) PAVING$/.test(x)),
    )
    if (paving.size === 1) lot.paving_type = title([...paving][0].split(' ')[0])
    await put('lot', lot)
    if (paving.size) await cite('lot', 'lot', 'misc')
    await link('property_has_lot', 'property', 'lot')
  }
  const owners = new Map()
  function title(x) {
    return x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  }
  async function party(raw, source, sale) {
    const name = clean(raw)
    // Some deed entries spell out both family names, surname first then surname last.
    const pair = /^([A-Z'-]+),? ([A-Z'-]+)( [A-Z])? (?:&|AND) ([A-Z'-]+)( [A-Z])? \1$/.exec(name)
    if (sale && pair && !/\b(?:TRUST|ESTATE|INC|LLC|BANK|HEIRS|PROPERTIES|COMPANY)\b/.test(name)) {
      await party(pair[1] + ', ' + pair[2] + (pair[3] || ''), source, sale)
      await party(pair[1] + ', ' + pair[4] + (pair[5] || ''), source, sale)
      return
    }
    let data, type
    if (/\b(?:INC|LLC|CORP|LLP|LP|LTD)\.?$/.test(name) && !/(?: AND |;|\bET AL\b)/.test(name)) {
      type = 'company'
      data = { name, sunbiz_document_number: null }
    } else {
      const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z]))?$/.exec(name)
      if (
        !m ||
        /\b(?:THE|OR|AND|TRUST|HEIRS|ESTATE|INC|LLC|JR|SR|II|III|BANK|PROPERTIES|COMPANY|DEPARTMENT|ASSOCIATION|CHURCH|FARMS|PARTNERS|UNKNOWN)\b/.test(
          name,
        )
      )
        return
      type = 'person'
      data = {
        ...emptyPerson,
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: m[3] || null,
      }
    }
    const code = JSON.stringify(data)
    if (owners.has(code) && sale) await cite(type, owners.get(code), source)
    if (!owners.has(code))
      owners.set(code, await put(type, data, source, type + '_' + (owners.size + 1)))
    const key = owners.get(code)
    if (sale) await link('sales_history_has_' + type, sale, key)
    else await link(type + '_has_property', key, 'property')
  }
  const first = clean(p.NAME1),
    second = clean(p.NAME2)
  if (/^(INC|LLC|LTD|CORP|LP)$/.test(second) || (/\bOF$/.test(first) && / INC$/.test(second)))
    await party(first + ' ' + second, 'parcel')
  else for (const owner of new Set([first, second])) await party(owner, 'parcel')
  for (const row of record.names) await party(row.TNNAM1, 'names')
  for (const [i, sale] of record.sales.entries())
    await party(sale.a.AMDNAM, 'history', 'sales_history_' + (i + 1))
  for (const [i, b] of record.major.entries()) {
    const structure = { ...emptyStructure }
    if (b.AGSTPR > 0) structure.number_of_stories = b.AGSTPR
    if (b.AHDESC === 'RANCH') structure.architectural_style_type = 'Ranch'
    if (b.AGSTPR === 1 && Number.isInteger(b.AHFNAR) && b.AHFNAR > 0 && b.AHCOMP === 100)
      structure.finished_base_area = b.AHFNAR
    if (b.FINISHEDBASEMENTSQFT > 0) structure.finished_basement_area = b.FINISHEDBASEMENTSQFT
    if (b.UNFINISHEDBASEMENTSQFT > 0) structure.unfinished_basement_area = b.UNFINISHEDBASEMENTSQFT
    if (!Object.values(structure).some((x) => x !== null)) continue
    const key = await put('structure', structure, 'major', 'structure_' + (i + 1))
    await link('property_has_structure', 'property', key)
    if (b.AIRTYPE === 'Heat Pump') {
      const util = await put(
        'utility',
        { ...emptyUtility, heating_system_type: 'HeatPump' },
        'major',
        'utility_' + (i + 1),
      )
      await link('property_has_utility', 'property', util)
    }
    for (const [space_type, count] of [
      ['Bedroom', b.AHBED_],
      ['Full Bathroom', b.AHBTH_],
      ['Half Bathroom / Powder Room', b.AHHBTH],
    ]) {
      if (!Number.isInteger(count) || count < 1 || b.AHCOMP !== 100) continue
      if (count > 200) throw Error('Unexpected room count')
      for (let n = 1; n <= count; n++) {
        const room = await put(
          'layout',
          {
            ...emptyLayout,
            space_type,
            space_type_index: String(n),
            building_number: b.AHIMNM,
            is_exterior: false,
            is_finished: true,
          },
          'major',
          'layout_' + (seq + 1),
        )
        await link('property_has_layout', 'property', room)
        await link('layout_has_structure', room, key)
      }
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
