const clerk = 'https://subscriber.hernandoclerk.com/'
const directory = clerk + 'data_files/official_records/'
const filename = /^\d\d-\d\d-(?:20)?\d\d\.csv$/
const unique = (items) => [...new Set(items)]
// Clerk exports repeat rows by party and legal description. Blank legal templates
// carry no collateral, but their party, book and timestamp fields still matter.
function parseIndex(csv) {
  const entries = []
  const pattern =
    /"((?:[^"]|"")*)","((?:[^"]|"")*)","(\d+)","([^"]*)","([^"]*)","([^"]*)","((?:[^"]|"")*)",([^,\r\n]+)(?:\r?\n|$)/y
  let pos = 0
  while (pos < csv.length) {
    const match = pattern.exec(csv)
    if (!match) throw Error('Unexpected Official Record Index row')
    const [grantor, grantee, id, book, page, type, legal, time] = match
      .slice(1)
      .map((x) => clean(x.replace(/""/g, '"')))
    entries.push({ grantor, grantee, id, book, page, type, legal, time, start: pos, end: pattern.lastIndex })
    pos = pattern.lastIndex
  }
  return entries
}
function matchIndex(a, rows) {
  const plat = /^(.+) UNIT (\d+)$/.exec(clean(a.LEGAL1))
  const lot = /^BLK (\d+) LOT (\d+)$/.exec(clean(a.LEGAL2))
  if (
    !plat ||
    !lot ||
    !/^\d+$/.test(a.LOT) ||
    !/^\d+$/.test(a.BLOCK) ||
    +lot[1] !== +a.BLOCK ||
    +lot[2] !== +a.LOT ||
    [a.LEGAL3, a.LEGAL4].some((line) => clean(line) && !/^ORB \d+ PG \d+$/.test(clean(line)))
  )
    throw Error('Expected single platted lot')
  const target = 'L' + lot[2] + ' Blk' + lot[1] + ' Un' + plat[2] + ' Sub' + plat[1] + ' S T R'
  const deedIds = unique(
    rows
      .filter(
        (r) => r.type === 'DEED' && r.book === String(a.LSALE_ORBOOK) && r.page === String(a.LSALE_ORPAGE),
      )
      .map((r) => r.id),
  )
  const loanIds = unique(rows.filter((r) => r.type === 'MORTGAGE' && r.legal === target).map((r) => r.id))
  if (deedIds.length !== 1 || !loanIds.length) throw Error('No matching recorded deed and mortgage')
  function document(id, type) {
    const all = rows.filter((r) => r.id === id)
    const first = all[0]
    if (
      !/^\d+$/.test(first.book) ||
      !/^\d+$/.test(first.page) ||
      !all.some((r) => r.legal === target) ||
      all.some(
        (r) =>
          r.type !== type ||
          r.book !== first.book ||
          r.page !== first.page ||
          r.time !== first.time ||
          (r.legal && r.legal !== 'L Blk Un Sub S T R' && r.legal !== target),
      )
    )
      throw Error('Inconsistent or multi-parcel instrument')
    return {
      ...first,
      grantors: unique(all.map((r) => r.grantor)),
      grantees: unique(all.map((r) => r.grantee)),
    }
  }
  const deed = document(deedIds[0], 'DEED')
  const date = /^(\d\d)\/(\d\d)\/(\d\d) \d{1,2}:\d\d:\d\d [AP]M$/.exec(deed.time)
  if (!date) throw Error('Unrecognized recording date')
  const recorded = '20' + date[3] + '-' + date[1] + '-' + date[2]
  const stamp = Date.parse(recorded)
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString().slice(0, 10) !== recorded ||
    !(a.LSALE_DATE > 0 && a.LSALE_DATE <= stamp) ||
    stamp > Date.now()
  )
    throw Error('Conflicting sale and recording dates')
  const same = (x, y) => x.length === y.length && x.every((v) => v && y.includes(v))
  const loans = loanIds.map((id) => {
    const m = document(id, 'MORTGAGE')
    if (m.time !== deed.time || !same(m.grantors, deed.grantees) || !same(m.grantors, owners(a)))
      throw Error('Conflicting mortgage, acquisition deed or ownership')
    return { ...m, recorded }
  })
  return { loans, related: rows.filter((r) => r.id === deed.id || loanIds.includes(r.id)) }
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
    throw Error('Expected formatted Hernando parcel number as text')
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw Error('Parcel or county mismatch')
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  if (
    !(a.SITUS_HOUSENO > 0) ||
    !clean(a.SITUS_STREET) ||
    !clean(a.SITUS_CITY) ||
    !/^\d{5}$/.test(clean(a.SITUS_ZIP5)) ||
    clean(a.SITUS_SECTYPE) ||
    clean(a.SITUS_SECLOC) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw Error('Incomplete, conflicting or multi-unit situs')
  return a
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL_NUMBER
  const query = request('source')
  if (query?.method !== 'GET' || query.url !== layer || query.multiValueQueryString?.where?.[0] !== where(id))
    throw Error('Unmatched parcel request')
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
    unit_identifier: null,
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
  await emit('parcel', { parcel_identifier: id })
  const index = input.captures.captures.find((c) => /^index-\d+-\d+$/.test(c.name))
  if (
    !index ||
    index.request.method !== 'GET' ||
    !index.request.url.startsWith(directory) ||
    !filename.test(index.request.url.slice(directory.length))
  )
    throw Error('Missing Clerk index request')
  const csv = await readCapture(index.name)
  const [, start, end] = index.name.split('-')
  if (Buffer.from(csv).length !== +end - +start + 1) throw Error('Truncated Clerk transaction')
  const rows = parseIndex(csv)
  const { loans, related } = matchIndex(a, rows)
  if (related.length !== rows.length) throw Error('Unrelated rows in transaction')
  const source = 'source_http_request_clerk'
  await evidence(index.name, source)
  for (const m of loans) {
    const key = 'loan_' + m.id
    // Index grantors are mortgagors. It does not establish who signed the note.
    // MERS is a registry or nominee, never infer it as the originating lender.
    const lenders = m.grantees.filter(
      (name) => !/^MORTGAGE ELECTRONIC REGISTRATION SYSTEMS\b|^MERS\b/.test(name),
    )
    const loan = {
      loan_identifier: '12053:' + m.id,
      recording_date: m.recorded,
      lender_name: lenders.length === 1 && lenders[0] ? lenders[0] : null,
      borrower_count: null,
      loan_amount: null,
      note_amount: null,
      loan_term_months: null,
      note_rate_percent: null,
      interest_rate_type: null,
      loan_closing_date: null,
      note_date: null,
      end_date: null,
      loan_purpose_type: null,
      mortgage_type: null,
      mers_mortgage_identification_number: null,
      trustee_name: null,
      occupancy: null,
      lien_priority_type: null,
      condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
      prepayment_penalty_indicator: null,
      property_address_as_written: null,
    }
    await emit('loan', loan, key, source)
    await link('loan_has_source_http_request', key, 'source_http_request')
    await link('loan_has_address', key, 'normalized_address')
    await link('parcel_has_loan', 'parcel', key)
    const deed = 'deed_' + m.id
    await emit(
      'deed',
      { deed_type: 'Mortgage', instrument_number: m.id, book: m.book, page: m.page },
      deed,
      source,
    )
    await link('loan_has_deed', key, deed)
    for (const [i, name] of m.grantors.entries()) {
      const parsed = party(name)
      if (!parsed) continue
      const [type, details] = parsed
      const person = type + '_' + m.id + '_' + i
      await emit(type, details, person, source)
      await link(type + '_has_loan', person, key)
    }
  }
}
