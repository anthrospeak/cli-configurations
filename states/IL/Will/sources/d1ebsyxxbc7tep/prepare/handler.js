const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw Error('Missing Will property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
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
    throw Error('Ambiguous or placeholder situs')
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
    throw Error('Missing, restricted or inconsistent Will bill')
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
    throw Error('Missing or ambiguous property address')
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
      throw Error('Inconsistent installment')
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

async function acquireParcel({ input, params, tools }) {
  const pin = input?.parcel_id
  if (
    typeof pin !== 'string' ||
    !/^\d{16}$/.test(pin) ||
    /^0+$/.test(pin) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only the 16-digit parcel_id is accepted')
  // The transient search envelope contains a search token. Capture only the
  // complete public bill, which independently carries its PIN and public ID.
  const res = await tools.http.request({
    url: api + 'Wildfire/Records',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    json: { value: pin, skip: 0, facets: {}, direct: false },
  })
  if (res.status !== 200) throw Error('Tax search HTTP ' + res.status)
  const j = res.json()
  if (j.TotalRecords !== 1 || j.Records?.length !== 1) throw Error('Missing or ambiguous tax bill')
  const row = j.Records[0]
  const expected = verify(row, pin)
  const bill = await tools.http.request({ url: api + 'Records/' + row.IDHash, method: 'GET' })
  if (bill.status !== 200) throw Error('Bill HTTP ' + bill.status)
  const detail = bill.json()
  if (
    detail.IDHash !== row.IDHash ||
    detail.ParcelID !== row.ParcelID ||
    JSON.stringify(verify(detail, pin)) !== JSON.stringify(expected)
  )
    throw Error('Tax search disagrees with public detail')
  await tools.capture.save('bill', bill)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
