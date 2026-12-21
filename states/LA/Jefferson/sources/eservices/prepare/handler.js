const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw Error('Conflicting units')
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or ambiguous address')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

// JPSO's search balance is not the tax levied. The history dialog labels each year's NetDue as Original Tax Due.
const url = 'https://eservices.jpso.com/PropertyTax/Property/'
const post = (op, json) => ({
  method: 'POST',
  url: url + op,
  headers: { 'content-type': 'application/json' },
  json,
})
function search(id) {
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || /^0+$/.test(id))
    throw Error('Use a ten-digit Jefferson parcel')
  return post('Search', {
    PropertyAddress: '',
    TaxNoticeNumber: [],
    ParcelNumber: [id],
    Options: {
      GroupBy: [],
      itemsPerPage: 10,
      page: 1,
      sortBy: [{ key: 'BillNumber', order: 'asc' }],
    },
  })
}
function detail(record, kind) {
  return post('GetProperty' + kind, {
    BillNumber: record.BillNumber,
    BillYear: record.BillYear,
    Options: {
      GroupBy: [],
      itemsPerPage: 100,
      page: 1,
      sortBy: [{ key: 'TaxYear', order: 'desc' }],
    },
  })
}
function rows(data) {
  if (
    !Array.isArray(data.Records) ||
    data.Records.length !== data.TotalRecords ||
    !data.TotalRecords
  )
    throw Error('Incomplete tax response')
  return data.Records
}
function notice(data, id) {
  const [r, ...others] = rows(data)
  if (
    others.length ||
    r.Parcel !== id ||
    r.BillNumber !== id ||
    !Number.isSafeInteger(r.BillYear) ||
    r.BillYear < 1900 ||
    !r.LegalDescription ||
    !Array.isArray(r.Transactions) ||
    !r.Transactions.length
  )
    throw Error('Inconsistent tax notice')
  // The collector concatenates legal description lines without a space at the wrap.
  const legal = clean(r.LegalDescription).replace(/([0-9])PLUS AN UNDIV/g, '$1 PLUS AN UNDIV')
  const condo = /CONDO(?:MINIUM)?\s*UNIT\b/.test(legal)
  const units = [...legal.matchAll(/\bUNIT\s*#?\s*([A-Z0-9-]+)\b/g)].map((m) => m[1])
  if (units.length > 1 || /\bUNITS\b|\bUNIT\s+\S+\s+(?:AND|&|THRU)\b/.test(legal))
    throw Error('Multiple units')
  const site = address(r.MunicipalAddress, null, null, units[0])
  if (
    /CONDO/.test(legal) &&
    (!condo ||
      !site.unit_identifier ||
      !/CONDO(?:MINIUM)?\s*UNIT\s*#?\s*[A-Z0-9-]+ PLUS AN UNDIV/.test(legal))
  )
    throw Error('Uncertain condominium unit')
  return { r, site, condo }
}
function dollars(n) {
  if (!Number.isFinite(n) || n < 0 || Math.abs(n * 100 - Math.round(n * 100)) > 0.0001)
    throw Error('Invalid tax amount')
  return Math.round(n * 100)
}
function audit(r, history, millage) {
  const years = new Map()
  for (const item of rows(history)) {
    const { TaxYear: y, BillNumber, Assessment, NetDue } = item
    if (
      clean(BillNumber) !== r.BillNumber ||
      !Number.isInteger(y) ||
      y < 1900 ||
      y > r.BillYear ||
      years.has(y)
    )
      throw Error('Conflicting tax years or bill numbers')
    dollars(Assessment)
    dollars(NetDue)
    years.set(y, item)
  }
  const current = years.get(r.BillYear)
  if (!current || current.Assessment !== r.Assessment)
    throw Error('Assessment does not agree with notice')
  for (const row of r.Transactions) {
    const y = years.get(row.TaxYear)
    if (
      !y ||
      clean(row.BillNumber) !== r.BillNumber ||
      row.Assessment !== y.Assessment ||
      row.NetDue !== y.NetDue
    )
      throw Error('Notice and history conflict')
  }
  let mills = 0,
    total = 0
  for (const row of rows(millage)) {
    if (!row.Category || !row.Description || !Number.isFinite(row.Millage) || row.Millage < 0)
      throw Error('Invalid millage component')
    mills += row.Millage
    total += dollars(row.Amount)
  }
  if (total !== dollars(current.NetDue))
    throw Error('Millage total does not agree with original levy')
  return { years, rate: Math.round(mills * 10000) / 10000 }
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is supported')
  const id = input.parcel_id

  async function get(name, request) {
    const reply = await tools.http.request(request)
    if (reply.status !== 200) throw Error(name + ' HTTP ' + reply.status)
    const data = reply.json()
    await tools.capture.save(name, reply)
    return data
  }
  const { r } = notice(await get('parcel', search(id)), id)
  audit(r, await get('history', detail(r, 'History')), await get('millage', detail(r, 'Millage')))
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
