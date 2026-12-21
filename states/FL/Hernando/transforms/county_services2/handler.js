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
    throw invalidSourceRecord;
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw invalidSourceRecord;
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR', 'SECTYPE', 'SECLOC']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  const placeholder =
    /^(?:N\/?A|UNK(?:NOWN)?|UNAVAILABLE|UNNAMED|NONE|NULL|TBD|NOT (?:AVAILABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|NAME|STREET)(?: ASSIGNED)?|UNASSIGNED|VACANT|PRIVATE|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|X+|0+)$/i
  const unit = clean(a.SITUS_SECLOC)
  const unitType = clean(a.SITUS_SECTYPE)
  if (
    !Number.isSafeInteger(a.SITUS_HOUSENO) ||
    a.SITUS_HOUSENO <= 0 ||
    [a.SITUS_STREET, a.SITUS_CITY].some(
      (v) => typeof v !== 'string' || !/[A-Z]/i.test(v) || placeholder.test(clean(v)),
    ) ||
    /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(a.SITUS_STREET) ||
    !/^[A-Z .'-]+$/i.test(clean(a.SITUS_CITY)) ||
    !/^3[2-4]\d{3}$/.test(clean(a.SITUS_ZIP5)) ||
    (clean(a.SITUS_ZIP4) && !/^\d{4}$/.test(clean(a.SITUS_ZIP4))) ||
    ((unit || unitType) &&
      (!/^(APT|UNIT|STE|#)$/.test(unitType) || !/^[A-Z0-9-]+$/.test(unit) || placeholder.test(unit))) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw invalidSourceRecord;
  return a
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL_NUMBER
  const query = request('source')
  if (
    input.captures.captures.length !== 1 ||
    query?.multiValueQueryString?.where?.length !== 1 ||
    query?.method !== 'GET' ||
    query.url !== layer ||
    query.multiValueQueryString?.where?.[0] !== where(id)
  )
    throw invalidSourceRecord;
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
    unit_identifier: clean(a.SITUS_SECLOC) || null,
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
    a.MAIL_CNTRY_CODE === 'US' &&
    !clean(a.MAIL_ADDR3) &&
    !clean(a.MAIL_ADDR4) &&
    (!clean(a.MAIL_ADDR2) ||
      clean(a.MAIL_ADDR2) === [clean(a.MAIL_CITY), a.MAIL_STATE, clean(a.MAIL_POSTALCODE)].join(' ')) &&
    clean(a.MAIL_ADDR1) === clean(a.SITUS_ADDRESS) &&
    clean(a.MAIL_CITY) === address.city_name &&
    a.MAIL_STATE === 'FL' &&
    mail?.[1] === address.postal_code
  let mailing = 'normalized_address'
  if (same && (mail[2] || null) !== address.plus_four_postal_code) {
    mailing = 'normalized_address_mail'
    await emit('normalized_address', { ...address, plus_four_postal_code: mail[2] || null }, mailing)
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
    if (!year && !amount) continue
    if (!Number.isInteger(year) || year < 1900 || !Number.isFinite(amount) || amount < 0)
      throw invalidSourceRecord;
    if (years.has(year) && years.get(year) !== amount) throw invalidSourceRecord;
    years.set(year, amount)
  }
  const roll = a.CER_ROLL_YEAR
  if (years.has(roll) && Number.isFinite(a.CER_AD_VAL_TAXES)) {
    let total = a.CER_AD_VAL_TAXES
    for (let n = 1; n <= 6; n++) total += a['CER_NAD_TAX' + n + '_AMT'] ?? 0
    if (Math.round(total * 100) !== Math.round(years.get(roll) * 100))
      throw invalidSourceRecord;
  }
  if (roll && !years.has(roll)) years.set(roll, undefined)
  if (!years.size) throw invalidSourceRecord;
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
      await emit('deed', {
        book: String(a.LSALE_ORBOOK),
        page: String(a.LSALE_ORPAGE),
      })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }

  // The parcel view supplies a building count, but neither finish flags nor a permit.
  if (Number.isInteger(a.STRUCTURE_COUNT) && a.STRUCTURE_COUNT > 0) {
    if (
      a.STRUCTURE_COUNT === 1 &&
      a.STRUCT1_BASE_SQFT > 0 &&
      a.STRUCT1_AUX_SQFT >= 0 &&
      a.CER_STRU_SQFT > 0 &&
      a.STRUCT1_BASE_SQFT + a.STRUCT1_AUX_SQFT !== a.CER_STRU_SQFT
    )
      throw Error('Inconsistent building area')
    await emit('structure', { ...emptyStructure, number_of_buildings: a.STRUCTURE_COUNT })
    await link('property_has_structure', 'property', 'structure')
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
