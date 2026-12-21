const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(v) {
  if (typeof v !== 'string' || !/^[A-Z0-9][A-Z0-9+-]{3,29}$/.test(v) || !/[1-9]/.test(v))
    throw Error('Invalid Marion parcel identifier')
  return v
}
function situs(line, second = '', city = '', zip = '') {
  let street = clean(line).toUpperCase().replace(/\./g, '')
  const unknown =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|VACANT|REDACTED|CONFIDENTIAL|EXEMPT|NO ADDRESS|N\/A|UNK|UNAVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDISCLOSED|UNDEFINED|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO LOCATION|NO SITE ADDRESS|UNADDRESSED|UNDEVELOPED|UNRATED|UNLOCATED|NOT PROVIDED|NOT KNOWN|NO ROAD|NO ADDRESS ASSIGNED|TO BE DETERMINED|NO NAME|NO PHYSICAL ADDRESS|WITHHELD)\b/
  city = clean(city).toUpperCase()
  zip = clean(zip)
  if (
    unknown.test(street) ||
    unknown.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}$/.test(zip))
  )
    throw invalidSourceRecord;
  let unit = null
  const u = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE|APARTMENT)\s+|#)\s*#?([A-Z0-9-]+)$/
  const extra = clean(second).toUpperCase()
  const onStreet = street.match(u)
  if (onStreet) {
    unit = onStreet[1]
    street = street.slice(0, onStreet.index)
  }
  if (extra) {
    const m = extra.match(u)
    if (unit || !m || m.index !== 0) throw invalidSourceRecord;
    unit = m[1]
  }
  if (unit && (unknown.test(unit) || !/[A-Z0-9]/.test(unit))) throw invalidSourceRecord;
  if (/#|\b(?:UNIT|APT|STE|SUITE|APARTMENT|BLDG|LOT|PO BOX)\b/.test(street) || !/^[A-Z0-9 '-]+$/.test(street))
    throw invalidSourceRecord;
  const words = street.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing street number')
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  const long = {
    LANE: 'LN',
    ROAD: 'RD',
    PLACE: 'PL',
    COURSE: 'CRSE',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    STREET: 'ST',
    COURT: 'CT',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
  }
  const last = words.at(-1)
  const suffix =
    words.length > 1 &&
    'Ave Blvd Cir Ct Crse Dr Hwy Ln Loop Pl Pkwy Rd St Ter Trl Way Run Pass Sq Trce Path Xing Plz Gln'
      .split(' ')
      .find((k) => k.toUpperCase() === (long[last] || last))
  if (suffix) words.pop()
  if (
    !words.length ||
    /^(?:0+|NA|NONE|N A|TEST|TBD|TBA|NOT ON FILE)$/.test(words.join(' ')) ||
    words.some((w) => dir.test(w)) ||
    !/[A-Z1-9]/.test(words.join(''))
  )
    throw Error('Invalid street name')
  return {
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Marion',
    state_code: 'FL',
    country_code: 'US',
  }
}
const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const where = (id) => "CO_NO=52 AND PARCEL_ID='" + id + "'"
function one(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  const id = parcel(row.PARCEL_ID)
  if (row.CO_NO !== 52 || clean(row.PARCELNO) !== id) throw invalidSourceRecord;
  return { row, id, address: situs(row.PHY_ADDR1, row.PHY_ADDR2, row.PHY_CITY, row.PHY_ZIPCD) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'record' || caps[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = caps[0].request
  const { id, row, address } = one(JSON.parse(await readCapture('record')))
  const q = request.multiValueQueryString
  if (request.url !== url || q?.where?.length !== 1 || q.where[0] !== where(id) || q.outFields?.[0] !== '*')
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.record)
  async function emit(type, row, name = type) {
    await writeJson(name, row)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('normalized_address', address)
  const r = row
  if (
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900 ||
    r.ASMNT_YR > 2999 ||
    ![r.JV, r.AV_NSD, r.TV_NSD, r.TV_SD, r.LND_VAL].every((x) => Number.isFinite(x) && x >= 0) ||
    r.TV_NSD > r.AV_NSD
  )
    throw Error('Missing or inconsistent assessment')
  const built = r.ACT_YR_BLT > 0 && r.ACT_YR_BLT <= r.ASMNT_YR ? r.ACT_YR_BLT : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(r.S_LEGAL) || null,
    property_structure_built_year: built,
    property_effective_built_year: r.EFF_YR_BLT > 0 && r.EFF_YR_BLT <= r.ASMNT_YR ? r.EFF_YR_BLT : undefined,
    property_usage_type: r.DOR_UC === '001' ? 'Residential' : undefined,
    build_status: r.NO_BULDNG > 0 ? 'Improved' : undefined,
    number_of_units: r.NO_RES_UNT > 0 ? r.NO_RES_UNT : undefined,
  })
  await emit('location', {
    township: clean(r.TWN) || null,
    range: clean(r.RNG) || null,
    section: clean(r.SEC) || null,
    block: null,
  })
  const tax = {
    tax_year: r.ASMNT_YR,
    property_building_amount: null,
    property_market_value_amount: r.JV,
    property_land_amount: r.LND_VAL,
    property_assessed_value_amount: r.AV_NSD,
    property_taxable_value_amount: r.TV_NSD,
    school_taxable_value_amount: r.TV_SD,
    property_exemption_amount: r.AV_NSD - r.TV_NSD,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    yearly_tax_amount: null,
  }
  if (r.JV_HMSTD > 0 && r.AV_HMSTD != null && r.AV_HMSTD <= r.JV_HMSTD)
    tax.homestead_cap_loss_amount = r.JV_HMSTD - r.AV_HMSTD
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  if (r.JV_HMSTD > 0 && r.AV_HMSTD > 0 && r.AV_NSD > r.TV_NSD) {
    await emit('tax_exemption', { exemption_type: 'Homestead', tax_year: r.ASMNT_YR })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
  }
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Florida statewide real property roll',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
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
