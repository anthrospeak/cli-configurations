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
    name: 'Hernando County public parcel record',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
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
    await link('tax_has_file', name, 'file')
    if (year !== roll) continue
    if (a.CER_EXEMPT_CNTY > 0) {
      await emit('tax_exemption', {
        tax_year: year,
        exemption_value: a.CER_EXEMPT_CNTY,
        taxable_value_amount: a.CER_TAXABLE_CNTY,
      })
      await link('tax_has_exemptions', name, 'tax_exemption')
    }

    await emit('tax_authority', {
      authority_name: 'Hernando County',
      authority_account_identifier: null,
      authority_category: 'County',
    })
    await link('property_has_tax_authority', 'property', 'tax_authority')
    await link('tax_has_authority', name, 'tax_authority')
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
