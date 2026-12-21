const tables = ['parcel_report_view', 'cama_rc', 'sales_history', 'deed_history', 'cama_res', 'cama_com']
const endpoint = 'https://gis.catawbacountync.gov/_ws/v2/ws_ims_attribute_query.php'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{12}(?:\d{4})?$/.test(id)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:UNK|UNKNOWN|NONE|NULL|VACANT|UNASSIGNED|TBD|UNNAMED|UNDEFINED|MULTIPLE|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TEST|NA|AND|OR|PO BOX|P O BOX)\b/
function site(p, a) {
  const street = clean(p.bldg_no) + ' ' + clean(p.street_name)
  const address = clean(a.prop_address)
  if (!address.startsWith(street + ' ') || placeholder.test(address)) throw invalidSourceRecord;
  const parts =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (ST|AVE|RD|DR|BLVD|CT|CIR|PKWY|TER|WAY|LN|PL|TRL|LOOP|PATH|XING|CV|PT|SQ|RUN|WALK|EXT|TRCE|HWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      street,
    )
  const place =
    /^(?:(?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+) )?([A-Z][A-Z '-]*) NC (\d{5})(?:-(\d{4}))?$/.exec(
      address.slice(street.length + 1),
    )
  if (
    !parts ||
    !place ||
    !/[A-Z]/.test(parts[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(parts[3] + ' ' + place[2]) ||
    /^(?:00000|99999)$/.test(place[3]) ||
    (clean(p.pinc_zip) && clean(p.pinc_zip) !== place[3])
  )
    throw invalidSourceRecord;
  const units = new Set(
    [parts[6], place[1], clean(p.unit_no).replace(/^(?:UNIT |APT |STE |SUITE |#) */, '')].filter(Boolean),
  )
  const unit = [...units][0] || null
  if (units.size > 1 || (unit && (placeholder.test(unit) || !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))))
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_name: parts[3],
    street_pre_directional_text: parts[2] || null,
    street_suffix_type: parts[4][0] + parts[4].slice(1).toLowerCase(),
    street_post_directional_text: parts[5] || null,
    city_name: place[2],
    state_code: 'NC',
    county_name: 'Catawba',
    country_code: 'US',
    route_number: null,
    postal_code: place[3],
    plus_four_postal_code: place[4] || null,
    unit_identifier: unit,
  }
}
function query(table, id) {
  return { table: ['bitek_' + table], fields: ['*'], where: ["where pinc = '" + id + "'"] }
}
function verify(rows, id) {
  if (!valid(id) || rows.parcel_report_view.length !== 1 || rows.cama_rc.length !== 1)
    throw invalidSourceRecord;
  const p = rows.parcel_report_view[0],
    a = rows.cama_rc[0]
  if (!/^[1-9]\d*$/.test(p.account) || p.account !== a.lrk || !/^20\d{2}$/.test(a.tax_year))
    throw Error('Missing or conflicting appraisal identity')
  for (const table of tables) {
    const records = rows[table]
    if (
      !Array.isArray(records) ||
      records.some(
        (r) =>
          r.pinc !== id || ('lrk' in r && r.lrk !== a.lrk) || ('tax_year' in r && r.tax_year !== a.tax_year),
      )
    )
      throw invalidSourceRecord;
  }
  for (const field of ['bldg_value', 'land_value', 'total_value']) {
    if (!/^\d+$/.test(a[field]) || p[field] !== a[field]) throw Error('Conflicting assessment')
  }
  if (clean(p.zoning) !== clean(a.zoning)) throw Error('Conflicting zoning')
  return { p, a, address: site(p, a) }
}
function day(s) {
  if (!s || s <= '1900-01-01') return null
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || new Date(s).toISOString().slice(0, 10) !== s)
    throw invalidSourceRecord;
  return s
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (table) => 'source_http_request_' + table
  const rows = {}
  const caps = input.captures.captures
  const id = caps[0]?.request.multiValueQueryString.where[0].match(/^where pinc = '(\d+)'$/)?.[1]
  if (
    !valid(id) ||
    caps.length !== tables.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  for (const { name: cap, request } of caps) {
    const name = tables.find((table) => table.replaceAll('_', '') === cap)
    const q = request.multiValueQueryString
    if (
      !tables.includes(name) ||
      rows[name] ||
      request.method !== 'GET' ||
      request.url !== endpoint ||
      Object.keys(q).length !== 3 ||
      Object.entries(query(name, id)).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v[0])
    )
      throw invalidSourceRecord;
    rows[name] = JSON.parse(await readCapture(cap))
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[cap])
  }
  const { p, a, address } = verify(rows, id)
  async function emit(type, data, source = 'parcel_report_view', name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.legal) || null,
    property_type: 'LandParcel',
  }
  if (clean(p.subdivnme)) property.subdivision = clean(p.subdivnme)
  const zones = [p.zoning, p.zoning2, p.zoning3].map(clean).filter(Boolean)
  if (zones.length) property.zoning = zones.join(', ')
  if (/^(?:1[6-9]|20)\d\d$/.test(p.yr_built)) property.property_structure_built_year = Number(p.yr_built)
  const res = rows.cama_res,
    com = rows.cama_com
  const cards = [...res, ...com]
  for (const list of [res, com]) {
    if (
      new Set(list.map((x) => x.card)).size !== list.length ||
      list.some((x) => !/^[1-9]\d*$/.test(x.card) || Number(x.max_sub_cn) !== list.length)
    )
      throw Error('Incomplete or duplicate building cards')
  }
  if (cards.length) property.property_type = 'Building'
  if (cards.length && Number(a.bldg_value) > 0) property.build_status = 'Improved'
  if (res.length && !com.length) property.property_usage_type = 'Residential'
  if (com.length && !res.length && com.every((c) => c.struc_type === 'MFG/PROCESSNG'))
    property.property_usage_type = 'Industrial'
  if (cards.length === 1) {
    const b = cards[0]
    if (/^(?:1[6-9]|20)\d\d$/.test(b.year_built)) {
      if (
        property.property_structure_built_year &&
        property.property_structure_built_year !== Number(b.year_built)
      )
        throw Error('Construction year mismatch')
      property.property_structure_built_year = Number(b.year_built)
    }
    if (/^[1-9]\d+$/.test(b.tot_living_area)) property.livable_floor_area = b.tot_living_area
    if (/^[1-9]\d*$/.test(b.no_units)) property.number_of_units = Number(b.no_units)
  }

  await emit('property', property)
  await emit('normalized_address', address, 'cama_rc')
  await link('normalized_address_has_source_http_request', 'normalized_address', key('parcel_report_view'))
  await emit('location', {
    township: clean(p.township) || null,
    block: clean(p.block) || null,
    lot: clean(p.lots) || null,
    range: null,
    section: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  function url(table) {
    return endpoint + '?table=bitek_' + table + '&fields=%2A&where=where%20pinc%20%3D%20%27' + id + '%27'
  }
  const file = await emit('file', {
    name: 'Catawba County parcel ' + id,
    original_url: url('parcel_report_view'),
  })
  await link('property_has_file', 'property', file)
  await emit(
    'tax',
    {
      tax_year: Number(a.tax_year),
      property_building_amount: Number(a.bldg_value),
      property_land_amount: Number(a.land_value),
      property_assessed_value_amount: Number(a.total_value),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
    'cama_rc',
  )
  await link('property_has_tax', 'property', 'tax')
  // A dated deed and a sale in the same book/page describe one transfer.
  // Keep the reported sale date distinct from the deed date and ignore plats.
  const ref = (r) =>
    [r.deed_bk, r.deed_pg].every(
      (x) => typeof x === 'string' && /^[0-9]+[A-Z]?$/.test(x) && !/^0+$/.test(x) && x !== '9999',
    )
      ? r.deed_bk + '/' + r.deed_pg
      : null
  const transfers = [],
    references = new Set(),
    ids = new Set()
  for (const s of rows.sales_history) {
    if (!s.sale_id || ids.has(s.sale_id)) throw Error('Conflicting sale ID')
    ids.add(s.sale_id)
    if (!day(s.sale_date) || s.deed_bk === '9999') continue
    if (ref(s) && references.has(ref(s))) throw Error('Ambiguous sale reference')
    if (ref(s)) references.add(ref(s))
    const data = { ownership_transfer_date: s.sale_date }
    // MULTIPLE SALE can be marked qualified. Never allocate a shared price.
    if (
      ['VALID SALE', 'FORECLOSURE', 'RELATED', 'NOT OPEN MARKET'].includes(clean(s.sale_validity)) &&
      /^[1-9]\d*$/.test(s.sale_price) &&
      Number.isSafeInteger(Number(s.sale_price)) &&
      ref(s)
    )
      data.purchase_price_amount = Number(s.sale_price)
    transfers.push({ data, row: s, source: 'sales_history' })
  }
  if (day(p.sale_date)) {
    const latest = transfers.filter((t) => t.row.sale_date === p.sale_date)
    if (
      !latest.length ||
      transfers.some((t) => t.row.sale_date > p.sale_date) ||
      (Number(p.sale_amount) > 0 && !latest.some((t) => t.row.sale_price === p.sale_amount))
    )
      throw invalidSourceRecord;
  }
  for (const d of rows.deed_history) {
    const same = transfers.find((t) => ref(d) && ref(t.row) === ref(d))
    if (same && same.source === 'deed_history' && day(d.deed_date) && same.row.deed_date !== d.deed_date)
      throw invalidSourceRecord;
    if (
      !ref(d) ||
      !day(d.deed_date) ||
      !['DEED', 'WARRANTY DEED', 'QUITCLAIM DEED', 'QUITCLAIM'].includes(clean(d.deed_type)) ||
      references.has(ref(d))
    )
      continue
    references.add(ref(d))
    transfers.push({ data: { ownership_transfer_date: d.deed_date }, row: d, source: 'deed_history' })
  }
  let index = 0
  for (const { data, row, source } of transfers) {
    const name = await emit('sales_history', data, source, 'sales_history_' + ++index)
    await link('property_has_sales_history', 'property', name)
    if (source === 'sales_history' && ref(row) && rows.deed_history.some((d) => ref(d) === ref(row)))
      await link('sales_history_has_source_http_request', name, key('deed_history'))
    if (ref(row)) {
      const deed = await emit(
        'deed',
        {
          book: row.deed_bk,
          page: row.deed_pg,
          ...(['QUITCLAIM', 'QUITCLAIM DEED'].includes(clean(row.deed_type))
            ? { deed_type: 'Quitclaim Deed' }
            : {}),
        },
        source,
        'deed_' + index,
      )
      await link('sales_history_has_deed', name, deed)
    }
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = Number(p.calcac)
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // The owner in the annual assessment may predate the current parcel report.
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let ownerIndex = 0
  for (const owner of new Set([clean(p.owner), clean(p.owner2)])) {
    if (!owner || placeholder.test(owner)) continue
    if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|COMPANY|ASSOCIATION)\.?$/.test(owner)) {
      const name = await emit(
        'company',
        { name: owner, sunbiz_document_number: null },
        'parcel_report_view',
        'company_' + ++ownerIndex,
      )
      await link('company_has_property', name, 'property')
    } else {
      const m = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(owner)
      if (
        !m ||
        /\b(?:BANK|TRUST|TRUSTEE|FAMILY|CORP|HEIRS|ESTATE|CHURCH|COUNTY|CITY|HOLDINGS|REALTY|HOMES|PROPERTIES|ET AL|JR|SR|II|III|IV)\b/.test(
          owner,
        )
      )
        continue
      const name = await emit(
        'person',
        {
          last_name: title(m[1]),
          first_name: title(m[2]),
          middle_name: m[3] ? title(m[3]) : null,
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'parcel_report_view',
        'person_' + ++ownerIndex,
      )
      await link('person_has_property', name, 'property')
    }
  }
  // Room counts alone cannot establish is_finished. Preserve them in the original card.
  let n = 0
  for (const b of cards) {
    ++n
    const source = res.includes(b) ? 'cama_res' : 'cama_com'
    if (n === 1 || b === com[0]) await link('property_has_source_http_request', 'property', key(source))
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
    if (Number(b.story_height) > 0) structure.number_of_stories = Number(b.story_height)
    if (b.exterior_wall === 'FRAME/VINYL') structure.exterior_wall_material_primary = 'Vinyl Siding'
    if (b.heating_res === 'CENTRAL/AC') {
      utility.cooling_system_type = 'CentralAir'
      utility.heating_system_type = 'Central'
    }
    if (b.system_type === 'HEAT PUMP') utility.heating_system_type = 'HeatPump'
    if (b.heat_fuel_type === 'ELECTRIC') utility.heating_fuel_type = 'Electric'
    // CAMA "GAS" does not distinguish propane from natural gas.
    if (com.includes(b)) {
      // Mixed BRICK/STUCCO sections do not specify the primary cladding.
      for (let i = 1; i <= 8; i++) {
        if (b['air_cond_' + i] === 'CENTRAL') utility.cooling_system_type = 'CentralAir'
      }
    }
    for (const [type, entity] of [
      ['structure', structure],
      ['utility', utility],
    ]) {
      if (Object.values(entity).every((x) => x == null)) continue
      const name = await emit(type, entity, source, type + '_' + n)
      await link('property_has_' + type, 'property', name)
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
