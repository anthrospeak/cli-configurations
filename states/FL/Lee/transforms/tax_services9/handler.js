const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
function where(id) {
  if (typeof id !== 'string' || !/^(?:0[1-9]|[12]\d|3[0-6])\d{4}[A-Z0-9]{11}$/.test(id))
    throw invalidSourceRecord;
  return "CO_NO=46 AND PARCEL_ID='" + id + "'"
}
function query(id) {
  return { where: [where(id)], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 46 ||
    r.FILE_T !== 'R' ||
    r.PARCEL_ID !== id ||
    r.PARCELNO !== id ||
    (String(r.CENSUS_BK || '').trim() && !String(r.CENSUS_BK).startsWith('12071'))
  )
    throw invalidSourceRecord;
  return r
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const masked =
  /\b(?:OBOR|CONFIDENTIAL|REDACTED|UNKNOWN|UNK|N\/?A|NONE|NULL|TBD|TBA|UNASSIGNED|NOT KNOWN|ADDRESS UNKNOWN|UNAVAILABLE|NOT AVAILABLE|NOT APPLICABLE|NO ADDRESS|MISSING|NO SITUS|NO NAME|NO SITE|UNDEVELOPED|NONAME|UNDETERMINED|ADDRESS PENDING|NOT LISTED|NO LOCATION|TO BE DETERMINED|NOT DISCLOSED|NO STREET|NO CITY|EXEMPT|PROTECTED|UNDISCLOSED|WITHHELD|MASKED|UNNAMED|VACANT|UNDETERMINED|INVALID|MULTIPLE|PENDING|TEST|UNLISTED|NOT PROVIDED|NOT ASSIGNED|PRIVATE|RESTRICTED|X{2,})\b/
function address(line, unit, city, postal, state = 'FL', site = true) {
  const street = upper(line)
  const m = street.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|ISLE|CSWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/,
  )
  const secondary = upper(unit).replace(/^(?:UNIT |APT |SUITE |STE |# ?)/, '')
  const zip = clean(postal).match(/^((?!00000)\d{5})(?:-?(\d{4}))?$/)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^(?:X|ADDRESS|SITE|STREET)$/.test(m[3]) ||
    /\b(?:UNIT|APT|SUITE|STE|N|S|E|W|NE|NW|SE|SW|PO BOX)\b/.test(m[3]) ||
    /\b(?:ST|RD|DR|LN|AVE|CT|TER|BLVD|PKWY|PL) \d/.test(m[3]) ||
    masked.test(upper([street, unit, city].join(' '))) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    !zip ||
    (site && !/^(?:339|341)\d{2}$/.test(zip[1])) ||
    (m[6] && secondary && m[6] !== secondary) ||
    (clean(unit) && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary)) ||
    /^(?:0+|X+|NONE|NULL|TBD|NA)$/.test(m[6] || secondary)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || secondary || null,
    route_number: null,
    city_name: upper(city),
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Lee' : undefined,
  }
}
function verify(input, name, expected, id) {
  const meta = input.captures
  const capture = meta.captures[0],
    request = capture?.request,
    q = request?.multiValueQueryString
  const encode = (v) => encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+')
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encode(v[0]))
      .join('&')
  if (
    meta.captures.length !== 1 ||
    capture.name !== name ||
    request?.method !== 'GET' ||
    request.url !== url ||
    (meta.request_identifier != null && meta.request_identifier !== id) ||
    meta.sourceUrl !== href ||
    Object.keys(q || {}).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw invalidSourceRecord;
  return request
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = 'parcel',
    data = JSON.parse(await readCapture(capture))
  const id = data.features?.[0]?.attributes?.PARCEL_ID
  const request = verify(input, capture, query(id), id),
    r = record(data, id)
  const site = address(r.PHY_ADDR1, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD)
  if (clean(r.PHY_ADDR2) && !/^(?:UNIT |APT |STE |SUITE |# ?)[A-Z0-9-]+$/.test(upper(r.PHY_ADDR2)))
    throw invalidSourceRecord;
  const legal = clean(r.S_LEGAL) || null
  if (
    (clean(r.DOR_UC) === '004' || /\bCONDO(?:MINIUM)?\b/i.test(legal || '')) &&
    !site.unit_identifier
  )
    throw invalidSourceRecord;
  if (clean(r.DOR_UC) === '004' || /\bCONDO(?:MINIUM)?\b/i.test(legal || '')) {
    const declared = upper(legal).match(/\b(?:APT|UNIT|APARTMENT) #?([A-Z0-9-]+)$/)?.[1]
    if (declared && declared !== site.unit_identifier) throw invalidSourceRecord;
  }
  for (const [field, part] of [
    [r.SEC, id.slice(0, 2)],
    [r.TWN, id.slice(2, 4) + 'S'],
    [r.RNG, id.slice(4, 6) + 'E'],
  ]) {
    if (clean(field) && clean(field) !== part) throw Error('Conflicting section, township or range')
  }

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture],
  )
  await emit('normalized_address', site)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')
  const year = r.ASMNT_YR
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2100 ||
    [r.JV, r.AV_NSD, r.TV_NSD, r.LND_VAL, r.AV_SD, r.TV_SD].some(
      (v) => !Number.isFinite(v) || v < 0,
    ) ||
    r.TV_SD > r.AV_SD ||
    r.TV_NSD > r.AV_NSD ||
    r.LND_VAL > r.JV
  )
    throw invalidSourceRecord;
  const use = /^\d{3}$/.test(clean(r.DOR_UC)) ? Number(r.DOR_UC) : undefined
  const validYear = (v) => (Number.isInteger(v) && v >= 1700 && v <= year ? v : undefined)
  const built = validYear(r.ACT_YR_BLT),
    units = Number.isInteger(r.NO_RES_UNT) && r.NO_RES_UNT > 0 ? r.NO_RES_UNT : undefined
  const subdivision =
    legal?.match(/^(CAPE CORAL UNIT \d+)(?:$| BLK )/)?.[1] || legal?.match(/^(.+?) PB \d/)?.[1]
  const details = {
    property_effective_built_year: validYear(r.EFF_YR_BLT),
    number_of_units: units,
    number_of_units_type: [undefined, 'One', 'Two', 'Three', 'Four'][units],
  }
  const location = {
    section: clean(r.SEC) || null,
    township: clean(r.TWN) || null,
    range: clean(r.RNG) || null,
    block: legal?.match(/\bBLK ([A-Z0-9]+) /)?.[1] || null,
    lot: legal?.match(/\bLOT ([A-Z0-9]+) (?:PB|BLK|OR)\b/)?.[1] || null,
  }
  const residential = [
    'VacantLand',
    'SingleFamily',
    'MobileHome',
    'MultipleFamily',
    'Condominium',
    'Cooperative',
    'Retirement',
    'MiscellaneousResidential',
    'MultipleFamily',
    'ResidentialCommonElementsAreas',
  ]
  const kind = residential[use] || 'LandParcel'
  const usage = residential[use]
    ? 'Residential'
    : use >= 10 && use < 40
      ? 'Commercial'
      : use >= 40 && use < 50
        ? 'Industrial'
        : use >= 50 && use < 70
          ? 'Agricultural'
          : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: kind,
    property_legal_description_text: legal,
    property_usage_type: usage,
    ownership_estate_type:
      kind === 'Condominium' ? 'Condominium' : kind === 'Cooperative' ? 'Cooperative' : undefined,
    structure_form: kind === 'MobileHome' ? 'MobileHome' : undefined,
    subdivision,
    property_structure_built_year: built,
    build_status: built ? 'Improved' : kind === 'VacantLand' ? 'VacantLand' : undefined,
    ...details,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')

  await emit('file', { name: 'Lee County assessment roll ' + year + ' ' + id, original_url })
  await link('property_has_file', 'property', 'file')
  await emit('tax', {
    tax_year: year,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: null,
    property_taxable_value_amount: r.TV_NSD,
    school_taxable_value_amount: r.TV_SD,
    property_assessed_value_amount: r.AV_NSD,
    property_market_value_amount: r.JV,
    property_land_amount: r.LND_VAL,
    property_exemption_amount: r.AV_NSD - r.TV_NSD,
    homestead_cap_loss_amount:
      r.JV_HMSTD > 0 && r.AV_HMSTD > 0 && r.JV_HMSTD >= r.AV_HMSTD
        ? r.JV_HMSTD - r.AV_HMSTD
        : undefined,
    agricultural_valuation_amount:
      use >= 50 && use < 70 && r.AV_CLASS_U > 0 ? r.AV_CLASS_U : undefined,
  })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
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
