const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  line = line.replace(/\b(NORTH|EAST|SOUTH|WEST)\b/g, (v) => v[0]).replace(/\.$/, '')
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NOT AVAILABLE|REDACTED|INVALID|MISSING|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|NULL)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw Error('Missing Hamilton property address')
  const marker = /(?:^|,? )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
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
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    WAY: 'Way',
    PARKWAY: 'Pkwy',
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
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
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
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Hamilton',
    country_code: 'US',
    route_number: null,
  }
}
const origin = 'https://secure2.hamiltoncounty.in.gov'
const api = origin + '/propertyreports/api/'
const digits = (s) => String(s).replace(/[.-]/g, '')
const upper = (s) => clean(s).toUpperCase()
const countyId = /^\d\d-\d\d-\d\d-\d\d-\d\d-\d{3}\.\d{3}$/
const stateId = /^29-\d\d-\d\d-\d{3}-\d{3}\.\d{3}-\d{3}$/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function siteOf(row, g) {
  check(
    !g.error &&
      !g.ownershipNull &&
      g.parcel === row.parcel &&
      g.parcelFormat === row.parcelFormat &&
      g.stateParcelFormat === row.stateParcelFormat &&
      g.homesteadCertName !== 'Not Available',
    'Missing, restricted or foreign property',
  )
  const cityZip = (s) => upper(s).replace(/, /, ' ')
  const site = address(
    upper(g.propAddressLine1ParcelOwnership),
    '',
    cityZip(g.propAddressLine2ParcelOwnership),
  )
  const legalUnits = [
    ...String(g.legal || '').matchAll(/(?:^|[\r\n])Unit +([A-Za-z0-9-]+)(?=[\r\n]|$)/gi),
  ]
  check(
    legalUnits.every((m) => upper(m[1]) === site.unit_identifier),
    'Conflicting legal unit',
  )
  function same(line, city, short = false) {
    const a = address(upper(line), '', cityZip(city))
    // The abbreviated statement line may omit a direction. Ownership and Search must agree in full.
    if (short && !a.street_pre_directional_text)
      a.street_pre_directional_text = site.street_pre_directional_text
    // Preserve an explicit unit only when both search and title agree,
    // and the legal description independently identifies it.
    if (short && !a.unit_identifier && legalUnits.length === 1) a.unit_identifier = site.unit_identifier
    check(
      JSON.stringify(a) === JSON.stringify(site),
      'Inconsistent property street, unit, city or postal code',
    )
  }
  same(row.propAddress, g.propAddressLine2ParcelOwnership)
  same(g.propAddressLine1, g.propAddressLine2, true)
  return { site, same }
}
async function records(id, get) {
  check(typeof id === 'string' && /^29\d{16}$/.test(id), 'Expected 18 digit Hamilton state parcel')
  const search = await get('search', api + 'Search', { selector: id })
  check(Array.isArray(search) && search.length === 1, 'Expected one parcel')
  const row = search[0]
  check(
    !row.error &&
      stateId.test(row.stateParcelFormat) &&
      digits(row.stateParcelFormat) === id &&
      countyId.test(row.parcelFormat) &&
      row.parcel === digits(row.parcelFormat),
    'Incorrect state or county parcel',
  )
  const parcel = row.parcel
  const g = await get('general', api + 'Property', { selector: 'general', parcel })
  const { site, same } = siteOf(row, g)
  const assessments = await get('assessments', api + 'Property', { selector: 'assessments', parcel })
  const year = (y) => typeof y === 'string' && /^20\d\d$/.test(y)
  check(
    Array.isArray(assessments) &&
      assessments.length &&
      new Set(assessments.map((a) => a.taxYear)).size === assessments.length,
    'Missing or duplicate assessments',
  )
  for (const a of assessments) {
    check(
      !a.error &&
        year(a.taxYear) &&
        +a.paidYear === +a.taxYear + 1 &&
        (!a.stateParcelFormat || a.stateParcelFormat === row.stateParcelFormat) &&
        (!a.parcel || a.parcel === parcel) &&
        (!a.parcelFormat || a.parcelFormat === row.parcelFormat),
      'Foreign assessment or year',
    )
  }
  const current = assessments.reduce((a, b) => (a.taxYear > b.taxYear ? a : b))
  check(
    current.fileExists === true &&
      /^\d{10}$/.test(current.lrsnFormatted) &&
      current.pdfURL ===
        origin + '/publicdocs/PRC/PRC' + current.taxYear + '/' + current.lrsnFormatted + '.pdf',
    'Missing or invalid record card',
  )
  const bytes = await get('card', current.pdfURL, {}, true)
  let transfers = [],
    bills = []
  transfers = await get('transfers', api + 'Transfer', { parcel: row.parcelFormat })
  check(
    Array.isArray(transfers) &&
      transfers.every(
        (t) => t.RedactTag === 'N' && t.type && t.date && typeof t.fromParcel === 'string',
      ),
    'Restricted or incomplete transfer history',
  )
  const statements = await get('statements', api + 'Statement', { selector: 'list', parcel })
  check(
    Array.isArray(statements) && new Set(statements.map((a) => a.year)).size === statements.length,
    'Bad tax statement index',
  )
  for (const st of statements) {
    check(st.parcelFormat === row.parcelFormat && year(st.year), 'Invalid tax statement')
    const b = await get('tax' + st.year, api + 'Statement', {
      selector: 'report',
      parcel,
      year: st.year,
    })
    check(
      !b.error &&
        b.parcelFormat === row.parcelFormat &&
        b.stateParcelFormat === row.stateParcelFormat &&
        b.taxYear === st.year,
      'Mismatched tax notice',
    )
    bills.push(b)
  }
  return { row, g, site, same, assessments, current, bytes, transfers, bills }
}
async function acquireParcel({ input, params, tools }) {
  check(
    input && Object.keys(input).join() === 'parcel_id' && !Object.keys(params || {}).length,
    'Expected only parcel_id',
  )
  await records(input.parcel_id, async (name, url, args, pdf) => {
    const spec = { url, method: 'GET' }
    if (Object.keys(args).length)
      spec.multiValueQueryString = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, [v]]))
    const r = await tools.http.request(spec)
    check(r.status === 200 && (!pdf || r.type === 'application/pdf'), name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return pdf ? r.body : r.json()
  })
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
