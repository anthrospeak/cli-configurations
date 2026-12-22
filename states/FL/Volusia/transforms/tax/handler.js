const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const suffixes =
  /^(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH|TRCE|PASS|XING|WALK|LNDG|GLN|PLZ|ROW|BND|HOLW|PARK|BLF|PLN|BR|KY|HBR|LKS|CSWY|GRV|LK|RTE|VW|RDG|MDWS|ML|GDNS|COR|HTS|SHRS|TRAK|IS|VLG|GTWY|PNE|VIS|EST|BCH)$/
function address(r) {
  const [no, pre, name, suffix, unit, city, zip, full] = [
    'ADRNO',
    'ADRDIR',
    'ADRSTR',
    'ADRSUF',
    'UNITNO',
    'CITYNAME',
    'ZIP1',
    'ADDRFULL',
  ].map((k) => clean(r[k]).toUpperCase())
  if (
    clean(r.ADRPRE) ||
    !/^[1-9]\d*[A-Z]?$/.test(no) ||
    (pre && !/^(?:N|NE|E|SE|S|SW|W|NW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (suffix && !suffixes.test(suffix)) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    !/^3[2-4]\d{3}(?:-?\d{4})?$/.test(zip) ||
    (clean(r.STATECODE) && clean(r.STATECODE) !== 'FL') ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX|REDACTED|MULTIPLE|CONFIDENTIAL)\b/.test(
      full + ' ' + city,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|NA|TBD|NONE|UNKNOWN)$/.test(unit))) ||
    (/^0[45]/.test(r.PC) && !unit)
  )
    return null
  const line = [no, pre, name, suffix].filter(Boolean).join(' ')
  if (
    full !== line &&
    !(unit && [' #', ' # ', ' UNIT ', ' APT ', ' STE ', ' '].some((x) => full === line + x + unit))
  )
    return null
  return {
    street_number: no,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit || null,
    route_number: null,
  }
}
function parcel(r) {
  const use = clean(r.PC).slice(0, 2)
  const count = Number(r.BLDGCOUNT)
  const property = {
    parcel_identifier: r.ALT_ID,
    // VCPA splits a continuous legal description at fixed-width boundaries, including mid-word.
    property_legal_description_text: clean([r.LEGAL1, r.LEGAL2, r.LEGAL3].join('')) || null,
    property_type: ['04', '05'].includes(use)
      ? 'Unit'
      : use === '02' && count === 1
        ? 'ManufacturedHome'
        : count > 0
          ? 'Building'
          : 'LandParcel',
  }
  if (['01', '02', '03', '04', '05', '08'].includes(use))
    property.property_usage_type = 'Residential'
  if (/^[1-3]\d$/.test(use)) property.property_usage_type = 'Commercial'
  if (/^4\d$/.test(use)) property.property_usage_type = 'Industrial'
  if (count > 0) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(clean(r.LIVUNIT))) property.number_of_units = Number(r.LIVUNIT)
  if (use === '08' && count === 1 && property.number_of_units > 1)
    property.structure_form =
      { 2: 'Duplex', 3: 'Triplex', 4: 'Quadplex' }[property.number_of_units] ?? 'MultiFamily5Plus'
  if (clean(r.SUBDIV)) property.subdivision = clean(r.SUBDIV)
  return property
}
// VCPA exports every field quoted. Preserve interior spaces and doubled quotes.
function rows(text) {
  const result = []
  const field = /"((?:[^"]|"")*)"(,|\r?\n|$)/y
  let i = 0,
    row = []
  while (i < text.length) {
    field.lastIndex = i
    const part = field.exec(text)
    if (!part) return null
    i = field.lastIndex
    row.push(part[1].replace(/""/g, '"'))
    if (part[2] !== ',') {
      result.push(row)
      row = []
    }
  }
  return row.length ? null : result
}
export async function handler({
  input,
  readCapture,
  writeJson,
  writeRelationship,
  skip,
  reject,
  block,
}) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const match = request?.body?.match(
    /^search_type=rpc&(?:short_parcel_id=(\d{4}[A-Z0-9]{8})|altkey=(\d{7}))$/,
  )
  if (
    captures.length !== 1 ||
    captures[0].name !== 'roll' ||
    request?.method !== 'POST' ||
    request.url !== 'https://vcpa.vcgov.org/api/export/parcel' ||
    request.headers?.['content-type'] !== 'application/x-www-form-urlencoded' ||
    request.multiValueQueryString ||
    !match
  )
    return reject('UNEXPECTED_ROLL_REQUEST')
  const selected = match[1] || match[2]
  const data = rows(await readCapture('roll'))
  if (
    !data?.length ||
    new Set(data[0]).size !== data[0].length ||
    ![
      'PARID',
      'ALT_ID',
      'ROLL',
      'TAXYR',
      'PC',
      'BLDGCOUNT',
      'ADDRFULL',
      'ADRNO',
      'ADRSTR',
      'CITYNAME',
      'ZIP1',
      'LANDJUST',
      'IMPRJUST',
      'TOTJUST',
      'STXBL',
      'COTXBL',
      'CITXBL',
    ].every((k) => data[0].includes(k))
  )
    return block('UNEXPECTED_ROLL_COLUMNS')
  if (data.length === 1) return skip('NO_ROLL_MATCH')
  if (data.length !== 2 || data[0].length !== data[1].length) return reject('AMBIGUOUS_ROLL_MATCH')
  const r = Object.fromEntries(data[0].map((k, i) => [k, data[1][i]]))
  if (r.ROLL !== 'REAL' || (match[1] ? r.ALT_ID : r.PARID) !== selected)
    return reject('MISMATCHED_ROLL_PARCEL')
  if (!/^(?:19|20)\d{2}$/.test(r.TAXYR)) return reject('INVALID_ROLL_YEAR')
  const tax = {
    tax_year: Number(r.TAXYR),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // Working-roll figures only. No bill, exemption or certified assessment is implied.
  for (const [key, field] of Object.entries({
    LANDJUST: 'property_land_amount',
    IMPRJUST: 'property_building_amount',
    TOTJUST: 'property_market_value_amount',
    STXBL: 'school_taxable_value_amount',
    COTXBL: 'county_taxable_value_amount',
    CITXBL: 'city_taxable_value_amount',
  })) {
    if (!r[key]) continue
    if (!/^\d+(?:\.\d{1,2})?$/.test(r[key]) || !Number.isFinite(Number(r[key])))
      return reject('INVALID_ROLL_AMOUNT')
    tax[field] = Number(r[key])
  }
  if (tax.property_market_value_amount == null) return skip('NO_WORKING_VALUE')
  const report =
    'Volusia County Property Appraiser provisional working roll ' + r.TAXYR + ' ' + r.ALT_ID
  const capture = 'roll'
  const original_url = request.url
  if (
    typeof r.ALT_ID !== 'string' ||
    !/^\d{4}[A-Z0-9]{8}$/.test(r.ALT_ID) ||
    /^0+$/.test(r.ALT_ID) ||
    !/^\d{7}$/.test(r.PARID)
  )
    return reject('INVALID_PARCEL_IDENTIFIERS')
  const supplied = input.captures.request_identifier
  if (
    supplied != null &&
    (typeof supplied !== 'string' || supplied.trim().toUpperCase().replace(/-/g, '') !== selected)
  )
    return reject('PARCEL_SELECTOR_MISMATCH')
  if (!/^\d+$/.test(clean(r.BLDGCOUNT))) return reject('MISSING_BUILDING_COUNT')
  const site = address(r)
  if (!site) return skip('NO_UNAMBIGUOUS_SITUS')
  const property = parcel(r)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  await writeJson('source_http_request', request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[capture],
    )
  async function emit(type, record, key = type) {
    await writeJson(key, record)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: report, original_url })
  await link('property_has_file', 'property', 'file')
  const location = {
    township: r.TOWNSHIP || null,
    range: r.RANGE || null,
    section: r.SECTION_PLSS || r.SECTION || null,
    block: r.BLOCK || null,
    lot: r.LOT || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
}
