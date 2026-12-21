const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/Assessor_GSACAMA/MapServer/37/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw invalidSourceRecord;
  if (a.CONF_FLG !== 0 || a.ParcelStatus?.trim() !== 'A') throw Error('Restricted or inactive parcel')
  return a
}

function transfers(a) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(a.SALEDATE)
  if (!match) return []
  const [, m, d, y] = match
  const date = y + '-' + m + '-' + d
  const ms = Date.parse(date)
  if (
    !Number.isFinite(ms) ||
    ms < Date.UTC(1901, 0, 1) ||
    ms > Date.now() ||
    new Date(ms).toISOString().slice(0, 10) !== date
  )
    return []
  const price = a.SALEPRICE
  const filter =
    Number.isSafeInteger(price) && price > 0
      ? "SALEDATE='" + a.SALEDATE + "' AND SALEPRICE=" + price
      : null
  return [{ date, price, filter }]
}

// A price repeated on other parcels may be consideration for the whole group.
// Fetch only the aggregate count on this same layer.
const countQuery = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function validCount(result) {
  if (
    result.error ||
    result.exceededTransferLimit ||
    !Number.isSafeInteger(result.count) ||
    result.count < 1
  )
    throw Error('Missing or inconsistent sale count')
  return result.count
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:UNKNOWN|N\/A|NONE|TBD|NULL|NOT AVAILABLE|_?UNSPECIFIED|VACANT|NO ADDRESS|UNASSIGNED|UNDESIGNATED|PRIVATE|UNK|ADDRESS UNKNOWN|0+)$/i
const direction = /^(?:N|S|W|E|NW|NE|SW|SE)$/
const suffixes =
  'ST RD LN DR PL ROW CIR CT AVE WAY TER HWY TRL LOOP PKWY BLVD SQ PT PLZ VW RUN PASS CV PATH ALY HTS XING RDG PARK GLN'.split(
    ' ',
  )
function address(raw, city, zip) {
  let line = clean(raw)
  const unit = /(?:\s+(?:UNIT|STE|APT|SUITE)\s+|\s*#\s*)([A-Z0-9-]+)$/.exec(line)
  if (unit) line = line.slice(0, unit.index).trim()
  if (
    /[#,;&/]|(?:^| )(?:UNIT|STE|APT|SUITE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NOT AVAILABLE|VACANT|TBD|UNK|NULL|NONE)(?: |$)/.test(
      line,
    ) ||
    missing.test(unit?.[1] ?? '')
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Invalid street number')
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes.includes(words.at(-1)) ? words.pop() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    direction.test(name) ||
    /\s\d+$/.test(name) ||
    /^P\.?O\.? BOX\b/.test(name) ||
    suffixes.includes(name)
  )
    throw Error('Missing or ambiguous street')
  if (city && (!/^[A-Z .'-]+$/.test(city) || missing.test(city))) throw Error('Invalid situs city')
  if (zip && !/^89\d{3}$/.test(zip)) throw Error('Invalid situs ZIP')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Washoe',
    state_code: 'NV',
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let seq = 0,
    expected = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function evidence(name, query) {
    const entries = captures.filter((c) => c.name === name)
    const req = entries[0]?.request,
      q = req?.multiValueQueryString
    if (
      entries.length !== 1 ||
      !input.capture_documents[name] ||
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected Washoe request')
    expected++
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, entity, key = type, refs = ['parcel']) {
    await writeJson(key, entity)
    for (const ref of refs)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
    return key
  }

  const a = parcel(JSON.parse(await readCapture('parcel')))
  const query = parcelQuery(String(a.APN))
  await evidence('parcel', query)
  const raw = clean(a.FULLADDRESS)
  const number = clean(a.STREETNUM),
    dir = clean(a.STREETDIR),
    street = clean(a.STREET)
  const streets = [number, dir, street].filter(Boolean).join(' ')
  if (!number || !street || raw !== streets) throw invalidSourceRecord;
  if (clean(a.str)) {
    const detailed = [a.str, a.str_sfx, a.str_sfx_dir].map(clean).filter(Boolean).join(' ')
    if (detailed !== street || clean(a.str_num_sfx))
      throw invalidSourceRecord;
  }
  const site = address(raw, clean(a.CITY) || clean(a.SITUSZIPCITY), clean(a.SITUSZIP))
  if (clean(a.SITUSZIPCITY) && site.city_name && clean(a.SITUSZIPCITY) !== site.city_name)
    throw invalidSourceRecord;

  const meaningful = (v) => (clean(v) && !missing.test(clean(v)) ? String(v).trim() : null)
  const property = {
    parcel_identifier: a.STRAP,
    property_type: 'LandParcel',
    property_legal_description_text: meaningful(a.LEGAL),
  }
  if (a.LAND_USE === '200') {
    property.property_usage_type = 'Residential'
    property.property_type = 'SingleFamily'
  }
  const zoning = meaningful(a.ZONING)
  if (zoning) property.zoning = zoning
  const sub = meaningful(a.SUBDIVISION)
  if (sub) property.subdivision = sub
  const built = a.YEARBLT
  if (Number.isInteger(built) && built > 1700 && built <= new Date().getUTCFullYear()) {
    property.property_structure_built_year = built
    property.build_status = 'Improved'
  }
  if (Number.isSafeInteger(a.UNITS) && a.UNITS > 0) property.number_of_units = a.UNITS
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const loc = {
    township: meaningful(a.TOWNSHIP),
    range: meaningful(a.RANGE),
    section: meaningful(a.SECTION),
    lot: meaningful(a.LOT),
    block: a.LEGAL ? meaningful(a.BLOCK) : null,
  }
  if (Object.values(loc).some(Boolean)) {
    await emit('location', loc)
    await link('property_has_location', 'property', 'location')
  }
  const original_url =
    url +
    '?' +
    Object.entries(query)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
  await emit('file', { name: 'Washoe County parcel ' + a.PIN, original_url })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: a.STRAP })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(a.ACREAGE) && a.ACREAGE > 0) {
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
    lot.lot_size_acre = a.ACREAGE
    lot.lot_area_sqft = Math.round(a.ACREAGE * 43560)
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const stories = /^(\d+(?:\.\d+)?) STORY(?: FINISHED)?$/.exec(clean(a.STORIES))
  if (stories && Number(stories[1]) > 0) {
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
    structure.number_of_stories = Number(stories[1])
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
  if (a.WATER_QI === 'Municipal') utility.water_source_type = 'Public'
  if (a.SEWER_QI === 'Municipal') utility.sewer_type = 'Public'
  if (a.WATER_QI === 'Well') utility.water_source_type = 'Well'
  if (a.SEWER_QI === 'Septic') utility.sewer_type = 'Septic'
  if (Object.values(utility).some(Boolean)) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  // Only enumerate interior residential rooms when the parcel reports completion
  // and a single dwelling. A decimal bath count cannot identify room types.
  if (a.PERCENTCOMP === 100 && a.LAND_USE === '200' && a.UNITS === 1) {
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
    // SQFEET has no breakdown into living, conditioned or accessory space.
    if (Number.isSafeInteger(a.SQFEET) && a.SQFEET > 0) {
      await emit(
        'layout',
        {
          ...layout,
          space_type: 'Building',
          space_type_index: '1',
          is_exterior: false,
          is_finished: true,
          size_square_feet: a.SQFEET,
          built_year: property.property_structure_built_year,
        },
        'layout_building',
      )
      await link('property_has_layout', 'property', 'layout_building')
    }
    let index = 0
    for (const [type, n] of [
      ['Bedroom', a.BEDROOMS],
      ['Full Bathroom', a.FULLBATH],
      ['Three-Quarter Bathroom', a.THREEQBATH],
      ['Half Bathroom / Powder Room', a.HALFBATH],
    ]) {
      if (!Number.isSafeInteger(n) || n <= 0 || n > 100) continue
      for (let i = 1; i <= n; i++) {
        const key = await emit(
          'layout',
          {
            ...layout,
            space_type: type,
            space_type_index: String(i),
            is_exterior: false,
            is_finished: true,
          },
          'layout_' + ++index,
        )
        await link('property_has_layout', 'property', key)
        if (Number.isSafeInteger(a.SQFEET) && a.SQFEET > 0)
          await link('layout_has_layout', 'layout_building', key)
      }
    }
  }
  // Labeled owner columns are independent of any parties to the recorded sale.
  const family = clean(a.LASTNAME).replace(/ ET AL$/, '')
  const given = clean(a.FIRSTNAME)
  const title = (s) => s[0] + s.slice(1).toLowerCase()
  const owners = []
  if (
    /^[A-Z]+$/.test(family) &&
    /^[A-Z]+(?: [A-Z])?(?: & [A-Z]+(?: [A-Z])?)?$/.test(given) &&
    !missing.test(given) &&
    !missing.test(family) &&
    !/^(?:INC|CORP|LLC|TRUST|LTD|BANK|LP)$/.test(family)
  ) {
    for (const value of given.split(' & ')) {
      const [first, middle] = value.split(' ')
      owners.push([
        'person',
        {
          first_name: title(first),
          middle_name: middle || null,
          last_name: title(family),
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ])
    }
  } else if (!given && / (LLC|INC|CORP|LTD|LP)\.?$/.test(family) && !family.includes(' & ')) {
    owners.push(['company', { name: family, sunbiz_document_number: null }])
  }

  // Additional comma-delimited owner columns carry separate people. A single
  // parcel mailing address is not necessarily the address of every co-owner.
  const primary = owners.length
  for (const entry of [a.OWNER2, a.OWNER3]) {
    const m = /^([A-Z]+), ([A-Z]+)(?: ([A-Z]))?$/.exec(clean(entry))
    if (!m || /^(?:TRUST|TRUSTEE|INC|LLC|BANK|CORP)$/.test(m[1])) continue
    const record = {
      first_name: title(m[2]),
      middle_name: m[3] || null,
      last_name: title(m[1]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
    if (!owners.some(([, p]) => JSON.stringify(p) === JSON.stringify(record)))
      owners.push(['person', record])
  }
  let mailing
  if (
    primary &&
    !clean(a.MAILING2) &&
    clean(a.MAILSTATE) === 'NV' &&
    clean(a.MAILCITY) &&
    /^\d{5}$/.test(clean(a.MAILZIP))
  ) {
    try {
      mailing = address(a.MAILING1, clean(a.MAILCITY), clean(a.MAILZIP))
      delete mailing.county_name
    } catch {
      /* Non-street postal lines stay in source evidence. */
    }
  }
  if (mailing) await emit('normalized_address', mailing, 'normalized_address_mail')
  for (const [i, [kind, person]] of owners.entries()) {
    const key = await emit(kind, person, kind + '_' + i)
    await link(kind + '_has_property', key, 'property')
    if (mailing && i < primary) await link(kind + '_has_mailing_address', key, 'normalized_address_mail')
  }

  // This is an issued permit printed on this parcel record, not a list source.
  if (
    clean(a.Permit_num) &&
    Number.isSafeInteger(a.Issue_dt) &&
    a.Issue_dt > 0 &&
    a.Issue_dt <= Date.now() &&
    a.Issue_dt % 86400000 === 0 &&
    clean(a.Permit_dscr)
  ) {
    const improvement = {
      permit_number: a.Permit_num.trim(),
      permit_issue_date: new Date(a.Issue_dt).toISOString().slice(0, 10),
      improvement_type: /^FENCE\b/.test(clean(a.Permit_dscr)) ? 'Fencing' : null,
      improvement_status: 'Permitted',
      completion_date: null,
      contractor_type: null,
    }
    await emit('property_improvement', improvement)
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }

  const amount = (x) => (Number.isFinite(x) && x >= 0 ? x : null)
  const year = (val) => {
    if (!/^(?:19|20)\d{2}$/.test(String(val)) || Number(val) > new Date().getUTCFullYear() + 1)
      throw invalidSourceRecord;
    return Number(val)
  }
  const base = (y) => ({
    tax_year: year(y),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  // Individually rounded assessed components may differ from the published total by one dollar.
  const tax = base(a.TAXYEAR)
  if (
    [a.LANDAPR, a.BUILDAPR, a.TOTALAPR, a.LANDASS, a.BUILDASS, a.TOTALASS].some(
      (x) => amount(x) == null,
    ) ||
    a.LANDAPR + a.BUILDAPR !== a.TOTALAPR ||
    Math.abs(a.LANDASS + a.BUILDASS - a.TOTALASS) > 1
  )
    throw invalidSourceRecord;
  Object.assign(tax, {
    property_building_amount: a.BUILDAPR,
    property_land_amount: a.LANDAPR,
    property_taxable_value_amount: a.TOTALAPR,
    property_assessed_value_amount: a.TOTALASS,
  })
  if (amount(a.EXEMPTASS) != null) tax.property_exemption_amount = a.EXEMPTASS
  const rolls = [tax]
  // FLATYEAR labels the billed amount, independently of the assessment vintage.
  if (a.FLATYEAR && a.NETTAX != null) {
    const fy = year(a.FLATYEAR)
    if (
      amount(a.NETTAX) == null ||
      amount(a.TAXVALUE) == null ||
      amount(a.ASSESSEDIMPS) == null ||
      amount(a.ASSESSEDLAND) == null ||
      Math.abs(a.ASSESSEDIMPS + a.ASSESSEDLAND - a.TAXVALUE) > 1 ||
      ![a.GROSSTAX, a.ABATE, a.EXEMPT].every(Number.isFinite) ||
      Math.abs(a.GROSSTAX + a.ABATE + a.EXEMPT - a.NETTAX) > 0.011
    )
      throw invalidSourceRecord;
    const bill = fy === tax.tax_year ? tax : base(fy)
    if (bill === tax && tax.property_assessed_value_amount !== a.TAXVALUE)
      throw invalidSourceRecord;
    // The separate bill gives assessed components only. Do not gross them up.
    if (bill !== tax) {
      bill.property_land_amount = a.ASSESSEDLAND
      bill.property_building_amount = a.ASSESSEDIMPS
    }
    bill.yearly_tax_amount = a.NETTAX
    bill.property_assessed_value_amount = a.TAXVALUE
    if (amount(a.EXEMPTION) != null) bill.property_exemption_amount = a.EXEMPTION
    if (bill !== tax) rolls.push(bill)
  }
  for (const roll of rolls) {
    const key = await emit('tax', roll, 'tax_' + roll.tax_year)
    await link('property_has_tax', 'property', key)
  }

  const sales = transfers(a)

  for (const [i, s] of sales.entries()) {
    const sale = { ownership_transfer_date: s.date },
      refs = ['parcel']
    if (s.filter) {
      const name = 'count' + i
      await evidence(name, countQuery(s.filter))
      refs.push(name)
      if (validCount(JSON.parse(await readCapture(name))) === 1) sale.purchase_price_amount = s.price
    }
    const key = await emit('sales_history', sale, 'sales_history_' + i, refs)
    // Sales History permits one primary property edge. Every row retains its evidence.
    if (!i) await link('property_has_sales_history', 'property', key)

    if (typeof a.DOCNUMBER === 'string' && /^[0-9]+$/.test(a.DOCNUMBER) && !/^0+$/.test(a.DOCNUMBER)) {
      await emit('deed', { instrument_number: a.DOCNUMBER })
      await link('sales_history_has_deed', key, 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }

  if (captures.length !== expected) throw invalidSourceRecord;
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
