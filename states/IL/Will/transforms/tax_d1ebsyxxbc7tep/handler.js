const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^(?:[1-9]\d*[A-Z]?|\d{1,2}[NSEW]\d{3})$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX)\b/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IL',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Will',
    country_code: 'US',
    route_number: null,
  }
}

// Will County Treasurer public real estate bills (Catalis), informational use only.
// https://willcountytreasurer.us/taxes.html#/WildfireSearch
const api = 'https://d1ebsyxxbc7tep.cloudfront.net/data/8ee9867e-b26c-4662-aa13-cdbbbe647ea9/'
function verify(a, pin) {
  if (
    typeof pin !== 'string' ||
    !/^\d{16}$/.test(pin) ||
    /^0+$/.test(pin) ||
    a.ParcelNumber !== pin ||
    a.BillingID !== pin ||
    a.CountyID !== '14099' ||
    a.Client !== '8ee9867e-b26c-4662-aa13-cdbbbe647ea9' ||
    a.Locked !== false ||
    a.RequiresAuthentication !== false ||
    (a.AuthenticationValues != null && Object.keys(a.AuthenticationValues).length) ||
    a.RequiresGetDelinquents ||
    a.isDelinquent ||
    a.IsFutureRecord !== false ||
    a.RecordType !== 'Current Tax' ||
    a.TaxTypeDesc !== a.RecordType ||
    !/^[0-9A-F]{32}$/.test(a.IDHash) ||
    !/^\d+$/.test(a.ParcelID) ||
    !Number.isInteger(a.Year) ||
    a.Year < 1901 ||
    a.Year > 2100 ||
    [a.TaxYear, a.TaxYear2].some((y) => y != null && Number(y) !== a.Year)
  )
    throw invalidSourceRecord;
  const s = a.PropertyAddress
  if (
    typeof s?.Line1 !== 'string' ||
    !Object.hasOwn(s, 'Line2') ||
    !Object.hasOwn(s, 'Line3') ||
    clean(s.Line3) ||
    !clean(s.City) ||
    s.State !== 'IL' ||
    !/^60\d{3}(?:-\d{4})?$/.test(s.Zip) ||
    (clean(s.Line2) && !/^(?:APT |STE |UNIT |SUITE |# ?)[A-Z0-9-]+$/.test(clean(s.Line2)))
  )
    throw invalidSourceRecord;
  const site = address(clean(s.Line1), clean(s.Line2), clean(s.City) + ' ' + s.State + ' ' + s.Zip)
  // This feed places directionals after the suffix. Retain the actual order.
  if (
    !Array.isArray(a.Installments) ||
    !a.HasMultipleInstallments ||
    a.Installments.filter((x) => x.HasInstallment === true).length !== 2
  )
    throw Error('Missing real estate installments')
  let cents = 0
  for (const [i, x] of a.Installments.entries()) {
    if (i >= 2 && x.HasInstallment === false && x.GrossTax === 0 && x.NetTax === 0) continue
    const amount = Math.round(x.GrossTax * 100)
    if (
      i >= 2 ||
      x.HasInstallment !== true ||
      x.InstallmentNumber !== String(i + 1) ||
      x.CountyID !== a.CountyID ||
      x.ParcelID !== a.ParcelID ||
      x.FutureCurrent !== 'C' ||
      !Number.isFinite(x.GrossTax) ||
      amount < 0 ||
      Math.abs(amount / 100 - x.GrossTax) > 0.00001 ||
      !Number.isSafeInteger(amount) ||
      !x.InstallmentDueDate?.startsWith(a.Year + 1 + '-')
    )
      throw invalidSourceRecord;
    cents += amount
  }
  return {
    site,
    tax: {
      tax_year: a.Year,
      yearly_tax_amount: cents / 100,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
  }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures
  const req = c?.request
  const a = JSON.parse(readCaptureBytes('bill').toString())
  const { site, tax } = verify(a, a.ParcelNumber)
  if (
    rest.length ||
    c.name !== 'bill' ||
    req.method !== 'GET' ||
    req.url !== api + 'Records/' + a.IDHash ||
    req.body != null ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.bill,
  )
  for (const [name, value] of Object.entries({
    property: {
      parcel_identifier: a.ParcelNumber,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    },
    location: {
      township: null,
      range: null,
      section: a.ParcelNumber.slice(4, 6),
      block: a.ParcelNumber.slice(6, 9),
      lot: a.ParcelNumber.slice(9, 12),
    },
    normalized_address: site,
    tax,
    file: {
      original_url: req.url,
      name: 'Will County real estate tax ' + a.Year + ' ' + a.ParcelNumber,
    },
  })) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_tax', 'property', 'tax')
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
