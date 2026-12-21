const endpoint =
  'https://apps.alamance-nc.com/arcgis/rest/services/Tax/AlamanceParcels/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    p.GPIN !== id ||
    p.AKGPAR?.trim() !== id ||
    !/^[1-9]\d{5}$/.test(p.PIN) ||
    p.AKPAR_?.trim() !== p.PIN ||
    !p.CAKPSAD?.trim() ||
    !(p.AKPST_ > 0)
  )
    throw invalidSourceRecord;
  return p
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'Rd St Dr Hwy Ln Ct Pl Blvd Cir Ave Way Trl Ter Loop Pkwy Run Path Walk Trce Sq Aly Pt Cv Xing Ext Rdg Park'.split(
    ' ',
  )
const aliases = {
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  COURT: 'Ct',
  PLACE: 'Pl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(street, city, state = 'NC', zip = '') {
  const line = clean(street)
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|VACANT|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|MULTIPLE|VARIOUS)\b/
  const secondary = /^(.+) (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(
    line,
  )
  const words = (secondary ? secondary[1] : line).split(' ')
  const number = words.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = direction.test(words[0]) ? words.shift() : null
  const post = direction.test(words[words.length - 1]) ? words.pop() : null
  const last = words.pop()
  const suffix = aliases[last] || suffixes.find((x) => x.toUpperCase() === last)
  const name = words.join(' ')
  const locality = clean(city)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|PO BOX|BOX)\b/.test(name) ||
    placeholder.test(line) ||
    (secondary && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary[2])) ||
    (locality &&
      (!/^[A-Z][A-Z '-]*$/.test(locality) || placeholder.test(locality))) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const plus = zip.replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: secondary?.[2] || null,
    city_name: locality || null,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function site(street, cityCode) {
  // A county jurisdiction in City Code Desc is not a situs city.
  const city = clean(cityCode)
  return {
    ...address(
      street,
      /^(ALAMANCE COUNTY|COUNTY OF ALAMANCE)$/.test(city) ? '' : city,
    ),
    county_name: 'Alamance',
  }
}

const captureName = 'parcel'
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== captureName)
    throw invalidSourceRecord;
  const request = captures[0].request
  if (request.method !== 'GET') throw Error('Unexpected method')
  const data = JSON.parse(await readCapture(captureName))
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, body, key = type) {
    await writeJson(key, body)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  const where = request.multiValueQueryString?.where
  const id = /^GPIN='((?!0{10})\d{10})'$/.exec(where?.[0])?.[1]
  if (
    !id ||
    request.url !== endpoint ||
    where.length !== 1 ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const p = parcel(data, id)
  const line = clean(p.CAKPSAD)
  const parts = [
    String(p.AKPST_) + clean(p.AKPSSX),
    p.AKPDIR,
    p.AKPSTN,
    p.AKPSTP,
    p.AKPDSX,
  ]
    .map(clean)
    .filter(Boolean)
  const unit = clean(p.AKPUN_).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const situs = site(line, p.XXCYDS)
  if (
    !clean(p.AKPSTN) ||
    !clean(p.AKPSTP) ||
    situs.street_name !== clean(p.AKPSTN) ||
    (situs.unit_identifier || '') !== unit ||
    line.replace(/ (?:APT |STE |UNIT |SUITE |#)\s*[A-Z0-9-]+$/, '') !==
      parts.join(' ')
  )
    throw invalidSourceRecord;
  await put('normalized_address', situs)
  const legal = [p.AKLAD1, p.AKLAD2, p.AKLAD3, p.AKLAD4]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const use = clean(p.XXDDC1)
  const year = p.AHACYR
  const mobile = use === 'MOBILE HOME REAL'
  const property = {
    parcel_identifier: p.GPIN,
    property_legal_description_text: legal || null,
    property_type: mobile
      ? 'ManufacturedHome'
      : year > 0
        ? 'Building'
        : 'LandParcel',
  }
  if (year > 0) {
    if (!Number.isInteger(year) || year < 1000 || year > p.AKYEAR + 1)
      throw invalidSourceRecord;
    property.property_structure_built_year = year
  }
  if (clean(p.AKLAD1).endsWith(' SUBD'))
    property.subdivision = clean(p.AKLAD1).slice(0, -5)
  if (use === 'SINGLE FAMILY' || mobile)
    property.property_usage_type = 'Residential'
  if (use === 'SINGLE FAMILY' && year > 0) property.number_of_units = 1
  if (mobile)
    property.structure_form =
      clean(p.XXCCDS) === 'DOUBLE/MULTI-WIDE'
        ? 'ManufacturedHousingMultiWide'
        : 'MobileHome'
  if (year > 0 && p.XXCOMP === 100) property.build_status = 'Improved'
  else if (year > 0 && p.XXCOMP > 0 && p.XXCOMP < 100)
    property.build_status = 'UnderConstruction'
  else if (!year && !p.AKICFM && use === 'BUILDERS LOT')
    property.build_status = 'VacantLand'
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    lot: /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    township: clean(p.XXTWDS) || null,
    block: null,
    section: null,
    range: null,
    latitude: null,
    longitude: null,
  })
  await link('property_has_location', 'property', 'location')
  if (
    !Number.isInteger(p.AKYEAR) ||
    p.AKYEAR < 1901 ||
    p.AKYEAR > 9999 ||
    ![p.AKICAS, p.AKLCAS, p.XXTCAS, p.AKICFM, p.AKLCFM, p.JMTCTM].every(
      (x) => Number.isFinite(x) && x >= 0,
    ) ||
    p.AKICAS + p.AKLCAS !== p.XXTCAS ||
    p.AKICFM + p.AKLCFM !== p.JMTCTM
  )
    throw Error('Missing year or conflicting assessment components')
  const tax = {
    tax_year: p.AKYEAR,
    property_building_amount: p.AKICAS,
    property_land_amount: p.AKLCAS,
    property_assessed_value_amount: p.XXTCAS,
    property_market_value_amount: p.JMTCTM,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // Zero taxable values coexist with positive tax owed on this service.
  if (p.XXTXVL > 0) tax.property_taxable_value_amount = p.XXTXVL
  if (p.CFTXOW > 0) tax.yearly_tax_amount = p.CFTXOW
  await put('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  await put('file', {
    name: 'Alamance County tax parcel ' + id,
    original_url: input.captures.sourceUrl.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  if (clean(p.XXDSDS)) {
    await put('tax_authority', {
      authority_name: clean(p.XXDSDS),
      authority_account_identifier: String(p.AKDSCD),
      authority_category: null,
    })
    await link('tax_has_authority', 'tax', 'tax_authority')
    await link('property_has_tax_authority', 'property', 'tax_authority')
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
