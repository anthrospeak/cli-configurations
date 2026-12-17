const clerk = 'https://subscriber.hernandoclerk.com/'
const directory = clerk + 'data_files/official_records/'
const filename = /^\d\d-\d\d-(?:20)?\d\d\.csv$/
const unique = (items) => [...new Set(items)]
// Clerk exports repeat rows by party and legal description. Blank legal templates
// carry no collateral, but their party, book and timestamp fields still matter.
function parseIndex(csv) {
  const entries = []
  const pattern =
    /"((?:[^"]|"")*)","((?:[^"]|"")*)","(\d+)","([^"]*)","([^"]*)","([^"]*)","((?:[^"]|"")*)",([^,\r\n]+)(?:\r?\n|$)/y
  let pos = 0
  while (pos < csv.length) {
    const match = pattern.exec(csv)
    if (!match) throw Error('Unexpected Official Record Index row')
    const [grantor, grantee, id, book, page, type, legal, time] = match
      .slice(1)
      .map((x) => clean(x.replace(/""/g, '"')))
    entries.push({ grantor, grantee, id, book, page, type, legal, time, start: pos, end: pattern.lastIndex })
    pos = pattern.lastIndex
  }
  return entries
}
function matchIndex(a, rows) {
  const plat = /^(.+) UNIT (\d+)$/.exec(clean(a.LEGAL1))
  const lot = /^BLK (\d+) LOT (\d+)$/.exec(clean(a.LEGAL2))
  if (
    !plat ||
    !lot ||
    !/^\d+$/.test(a.LOT) ||
    !/^\d+$/.test(a.BLOCK) ||
    +lot[1] !== +a.BLOCK ||
    +lot[2] !== +a.LOT ||
    [a.LEGAL3, a.LEGAL4].some((line) => clean(line) && !/^ORB \d+ PG \d+$/.test(clean(line)))
  )
    throw Error('Expected single platted lot')
  const target = 'L' + lot[2] + ' Blk' + lot[1] + ' Un' + plat[2] + ' Sub' + plat[1] + ' S T R'
  const deedIds = unique(
    rows
      .filter(
        (r) => r.type === 'DEED' && r.book === String(a.LSALE_ORBOOK) && r.page === String(a.LSALE_ORPAGE),
      )
      .map((r) => r.id),
  )
  if (deedIds.length !== 1) throw Error('No matching recorded deed')
  function document(id, type) {
    const all = rows.filter((r) => r.id === id)
    const first = all[0]
    if (
      !/^\d+$/.test(first.book) ||
      !/^\d+$/.test(first.page) ||
      !all.some((r) => r.legal === target) ||
      all.some(
        (r) =>
          r.type !== type ||
          r.book !== first.book ||
          r.page !== first.page ||
          r.time !== first.time ||
          (r.legal && r.legal !== 'L Blk Un Sub S T R' && r.legal !== target),
      )
    )
      throw Error('Inconsistent or multi-parcel instrument')
    return {
      ...first,
      grantors: unique(all.map((r) => r.grantor)),
      grantees: unique(all.map((r) => r.grantee)),
    }
  }
  const deed = document(deedIds[0], 'DEED')
  const date = /^(\d\d)\/(\d\d)\/(\d\d) \d{1,2}:\d\d:\d\d [AP]M$/.exec(deed.time)
  if (!date) throw Error('Unrecognized recording date')
  const recorded = '20' + date[3] + '-' + date[1] + '-' + date[2]
  const stamp = Date.parse(recorded)
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString().slice(0, 10) !== recorded ||
    !(a.LSALE_DATE > 0 && a.LSALE_DATE <= stamp) ||
    stamp > Date.now()
  )
    throw Error('Conflicting sale and recording dates')
  const same = (x, y) => x.length === y.length && x.every((v) => v && y.includes(v))
  if (!same(deed.grantees, owners(a))) throw Error('Deed grantees do not match the parcel owners')
  return { deed, related: rows.filter((r) => r.id === deed.id) }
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
// Accept simple surname-first index names only. Do not split fiduciaries into people.
function party(name) {
  if (/\b(?:LLC|INC|CORP|CORPORATION|LTD|LP)\.?$/.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  if (
    /\b(?:TRUST|TRSTE|TRUSTEE|ET AL|ET UX|ESTATE|JR|SR|II|III|IV|AND|LIFE EST)\b/.test(name) ||
    !/^([A-Z]+) ([A-Z]+)( [A-Z]+)?$/.test(name)
  )
    return null
  const [last_name, first_name, middle_name] = name.split(' ').map((s) => s[0] + s.slice(1).toLowerCase())
  return [
    'person',
    {
      last_name,
      first_name,
      middle_name: middle_name || null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function owners(a) {
  return [
    ...new Set(
      [a.OWNER_NAME, a.OWNER_NAME2]
        .map(clean)
        .filter(Boolean)
        .flatMap((name) => (/\b(?:INC|LLC|TRUST|CORP|LTD)\b/.test(name) ? [name] : name.split(/,\s*/))),
    ),
  ]
}
const layer =
  'https://services2.arcgis.com/x5zvhhxfUuRDntRe/arcgis/rest/services/Parcels/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{2} [A-Z0-9]{4} [A-Z0-9]{4} [A-Z0-9]{4}$/.test(id)
  )
    throw Error('Expected formatted Hernando parcel number as text')
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw Error('Parcel or county mismatch')
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  if (
    !(a.SITUS_HOUSENO > 0) ||
    !clean(a.SITUS_STREET) ||
    !clean(a.SITUS_CITY) ||
    !/^\d{5}$/.test(clean(a.SITUS_ZIP5)) ||
    clean(a.SITUS_SECTYPE) ||
    clean(a.SITUS_SECLOC) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw Error('Incomplete, conflicting or multi-unit situs')
  return a
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL_NUMBER
  const query = request('source')
  if (query?.method !== 'GET' || query.url !== layer || query.multiValueQueryString?.where?.[0] !== where(id))
    throw Error('Unmatched parcel request')
  const a = parcel(data, id)
  const suffix = clean(a.SITUS_STRTYPE)
  const address = {
    street_number: String(a.SITUS_HOUSENO),
    street_name: clean(a.SITUS_STREET),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: clean(a.SITUS_PREDIR) || null,
    street_post_directional_text: clean(a.SITUS_SUFFDIR) || null,
    city_name: clean(a.SITUS_CITY),
    postal_code: clean(a.SITUS_ZIP5),
    plus_four_postal_code: clean(a.SITUS_ZIP4) || null,
    county_name: 'Hernando',
    state_code: 'FL',
    country_code: 'US',
    unit_identifier: null,
    route_number: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(capture, name) {
    await writeJson(name, request(capture))
    await link('source_http_request_has_source_document', name, input.capture_documents[capture])
  }
  async function emit(type, value, name = type, source = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  await evidence('source', 'source_http_request')
  await emit('normalized_address', address)
  const built =
    a.STRUCT1_ACT_YEAR > 1700 && a.STRUCT1_ACT_YEAR <= a.CER_ROLL_YEAR ? a.STRUCT1_ACT_YEAR : undefined
  const home = a.CER_DOR_CODE === 1
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4].map(clean).filter(Boolean).join(' ')
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: /\bUNIT \d+$/.test(clean(a.LEGAL1)) ? clean(a.LEGAL1) : undefined,
    property_usage_type: home ? 'Residential' : undefined,
    property_structure_built_year: built,
    number_of_units: a.CER_RESID_UNITS || undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: clean(a.TOWNSHIP) || null,
    range: clean(a.RANGE) || null,
    section: clean(a.SECTION) || null,
    block: clean(a.BLOCK) || null,
    lot: clean(a.LOT) || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name:
      a.LSALE_ORBOOK > 0 && a.LSALE_ORPAGE > 0
        ? 'Hernando County parcel record with sale in OR ' + a.LSALE_ORBOOK + '/' + a.LSALE_ORPAGE
        : 'Hernando County public parcel record',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const sqft = a.LAND_SQFT
  if (sqft > 0) {
    await emit('lot', {
      ...emptyLot,
      lot_area_sqft: sqft,
      lot_size_acre: a.LAND_ACRES || undefined,
      lot_type: sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // Reuse street components only when the complete mailing street, city and ZIP agree.
  const mail = clean(a.MAIL_POSTALCODE).match(/^(\d{5})(?:-?(\d{4}))?$/)
  const same =
    a.MAIL_VALID_FLAG === 'Y' &&
    clean(a.MAIL_ADDR1) === clean(a.SITUS_ADDRESS) &&
    clean(a.MAIL_CITY) === address.city_name &&
    a.MAIL_STATE === 'FL' &&
    mail?.[1] === address.postal_code
  let mailing = 'normalized_address'
  if (same && mail[2] && mail[2] !== address.plus_four_postal_code) {
    mailing = 'normalized_address_mail'
    await emit('normalized_address', { ...address, plus_four_postal_code: mail[2] }, mailing)
  }
  for (const [i, name] of owners(a).entries()) {
    const parsed = party(name)
    if (!parsed) continue
    const [type, details] = parsed
    const key = type + '_' + i
    await emit(type, details, key)
    await link(type + '_has_property', key, 'property')
    if (same) await link(type + '_has_mailing_address', key, mailing)
  }
  const years = new Map()
  for (let i = 1; i <= 4; i++) {
    const year = a['TAX_YEAR' + i],
      amount = a['TAXES_YEAR' + i]
    if (!year || !Number.isFinite(amount)) continue
    if (years.has(year) && years.get(year) !== amount) throw Error('Conflicting annual tax totals')
    years.set(year, amount)
  }
  const roll = a.CER_ROLL_YEAR
  if (roll && !years.has(roll)) years.set(roll, undefined)
  if (!years.size) throw Error('No tax years')
  for (const [year, amount] of years) {
    const name = 'tax_' + year
    const tax = {
      tax_year: year,
      yearly_tax_amount: amount,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    }
    // Certified values belong only to the certified roll. Historical amounts are annual totals.
    if (year === roll)
      Object.assign(tax, {
        property_building_amount: a.CER_BLDG_VALUE,
        property_land_amount: a.CER_LAND_VALUE,
        property_assessed_value_amount: a.CER_ASSESSED_CNTY,
        property_market_value_amount: a.CER_JUST_VALUE,
        property_exemption_amount: a.CER_EXEMPT_CNTY,
        property_taxable_value_amount: a.CER_TAXABLE_CNTY,
        county_taxable_value_amount: a.CER_TAXABLE_CNTY,
        school_taxable_value_amount: a.CER_TAXABLE_SCHL,
        special_district_taxable_value_amount: a.CER_TAXABLE_SWFW,
        city_taxable_value_amount: a.CER_ASSESSED_MUNI > 0 ? a.CER_TAXABLE_MUNI : undefined,
      })
    await emit('tax', tax, name)
    await link('property_has_tax', 'property', name)
    if (year !== roll) continue
    for (const [code, title, kind] of [
      ['CNTY', 'Hernando County', 'County'],
      ['SCHL', 'Hernando County School District', 'School District'],
      ['SWFW', 'Southwest Florida Water Management District', 'Water District'],
    ]) {
      const jurisdiction = 'tax_jurisdiction_' + code.toLowerCase()
      await emit('tax_jurisdiction', { jurisdiction_name: title, jurisdiction_type: kind }, jurisdiction)
      await link('tax_has_tax_jurisdiction', name, jurisdiction)
      const exemption = a['CER_EXEMPT_' + code]
      if (exemption > 0) {
        const key = 'tax_exemption_' + code.toLowerCase()
        await emit(
          'tax_exemption',
          { tax_year: year, exemption_value: exemption, taxable_value_amount: a['CER_TAXABLE_' + code] },
          key,
        )
        await link('tax_jurisdiction_has_tax_exemption', jurisdiction, key)
      }
    }
    // Additional non-ad valorem service units are separately identified in
    // the roll, but their charges are already included in the annual total.
    for (let n = 1; n <= 6; n++) {
      const title = clean(a['CER_NAD_TAX' + n + '_DSC'])
      if (!title || !a['CER_NAD_TAX' + n + '_AMT']) continue
      const key = 'tax_jurisdiction_service_' + n
      const type = /FIRE.*DISTRICT/.test(title)
        ? 'Fire District'
        : /\b(MSBU|SERVICE UNIT)\b/.test(title)
          ? 'Special District'
          : null
      if (!type) continue
      await emit('tax_jurisdiction', { jurisdiction_name: title, jurisdiction_type: type }, key)
      await link('tax_has_tax_jurisdiction', name, key)
    }
  }
  if (
    Number.isInteger(a.LSALE_DATE) &&
    a.LSALE_DATE !== 0 &&
    a.LSALE_DATE > Date.UTC(1900, 0, 1) &&
    a.LSALE_DATE % 86400000 === 0 &&
    a.LSALE_DATE <= Date.now()
  ) {
    await emit('sales_history', {
      ownership_transfer_date: new Date(a.LSALE_DATE).toISOString().slice(0, 10),
      purchase_price_amount: a.LSALE_PRICE > 0 ? a.LSALE_PRICE : undefined,
    })
    await link('property_has_sales_history', 'property', 'sales_history')
    if (a.LSALE_ORBOOK > 0 && a.LSALE_ORPAGE > 0) {
      const index = input.captures.captures.find((c) => /^index-\d+-\d+$/.test(c.name))
      let instrument
      if (index) {
        if (
          index.request.method !== 'GET' ||
          !index.request.url.startsWith(directory) ||
          !filename.test(index.request.url.slice(directory.length))
        )
          throw Error('Missing Clerk index request')
        const csv = await readCapture(index.name)
        const [, start, end] = index.name.split('-')
        if (Buffer.from(csv).length !== +end - +start + 1) throw Error('Truncated Clerk transaction')
        const rows = parseIndex(csv)
        const { deed, related } = matchIndex(a, rows)
        if (related.length !== rows.length) throw Error('Unrelated rows in transaction')
        const source = 'source_http_request_clerk'
        await evidence(index.name, source)

        instrument = deed.id
        await link('sales_history_has_source_http_request', 'sales_history', source)
        for (const [i, name] of owners(a).entries()) {
          const parsed = party(name)
          if (!parsed) continue
          const type = parsed[0],
            key = type + '_' + i
          await link('sales_history_has_' + type, 'sales_history', key)
          await link(type + '_has_source_http_request', key, source)
        }
      }
      await emit('deed', {
        book: String(a.LSALE_ORBOOK),
        page: String(a.LSALE_ORPAGE),
        instrument_number: instrument,
      })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
      if (index) await link('deed_has_source_http_request', 'deed', 'source_http_request_clerk')
    }
  }
  // The public view describes structure 1. Its base and auxiliary areas must reconcile.
  if (
    home &&
    built &&
    a.STRUCTURE_COUNT === 1 &&
    a.STRUCT1_BASE_SQFT > 0 &&
    Number.isInteger(a.STRUCT1_AUX_SQFT) &&
    a.STRUCT1_AUX_SQFT >= 0 &&
    a.STRUCT1_BASE_SQFT + a.STRUCT1_AUX_SQFT === a.CER_STRU_SQFT
  ) {
    await emit('property_improvement', {
      improvement_type: 'ResidentialConstruction',
      improvement_status: null,
      contractor_type: null,
      completion_date: null,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
    await emit('layout', {
      ...emptyLayout,
      space_type: 'Building',
      space_type_index: '1',
      built_year: built,
      is_finished: true,
      is_exterior: false,
      size_square_feet: a.STRUCT1_BASE_SQFT,
      total_area_sq_ft: a.CER_STRU_SQFT,
    })
    await emit('structure', { ...emptyStructure, number_of_buildings: a.STRUCTURE_COUNT })
    await link('property_has_layout', 'property', 'layout')
    await link('property_has_structure', 'property', 'structure')
    await link('layout_has_structure', 'layout', 'structure')
  }
}
