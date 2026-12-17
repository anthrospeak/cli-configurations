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
// For a parcel-only seed, locate a candidate weekly export by the opening
// book/page of each issue. This is only a hint: proof requires the full join.
async function discover(tools, a) {
  const page = await tools.http.get(clerk)
  if (page.status !== 200) throw Error('Cannot read Clerk index directory')
  const files = unique(
    [...page.text().matchAll(/href="\/data_files\/official_records\/(\d\d-\d\d-(?:20)?\d\d\.csv)"/g)].map(
      (m) => m[1],
    ),
  )
  const date = (s) => s.slice(-6, -4) + s.slice(0, 5)
  files.sort((x, y) => (date(x) < date(y) ? -1 : 1))
  let low = 0,
    high = files.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const start = await tools.http.request({
      url: directory + files[mid],
      method: 'GET',
      headers: { Range: 'bytes=0-1023' },
    })
    if (start.status !== 206) throw Error('Missing Clerk range support. Supply index_file.')
    const first = parseIndex(start.text().split('\n')[0].trim())[0]
    if (!first || !(+first.book > 0 && +first.page > 0))
      throw Error('Unknown beginning of index. Supply index_file.')
    if (+first.book < a.LSALE_ORBOOK || (+first.book === a.LSALE_ORBOOK && +first.page <= a.LSALE_ORPAGE))
      low = mid + 1
    else high = mid
  }
  return files[low - 1]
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
const fields =
  'PARCEL_NUMBER,STCOFIPS,CONFIDENTIAL,SITUS_ADDRESS,SITUS_HOUSENO,SITUS_PREDIR,SITUS_STREET,SITUS_STRTYPE,SITUS_SUFFDIR,SITUS_SECTYPE,SITUS_SECLOC,SITUS_CITY,SITUS_ZIP5,SITUS_ZIP4,LEGAL1,LEGAL2,LEGAL3,LEGAL4,BLOCK,LOT,OWNER_NAME,OWNER_NAME2,LSALE_DATE,LSALE_ORBOOK,LSALE_ORPAGE,LSALE_PRICE,LSALE_QUALCD,LSALE_VORICD'
export async function fetch({ input, params, tools }) {
  const id =
    input.parcel_id ?? input.parcel?.parcel_identifier ?? input.source_identifier ?? input.request_identifier
  const condition = where(id)
  for (const key of [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier])
    if (key != null && key !== id) throw Error('Conflicting parcel identifiers')
  const reply = await tools.http.request({
    method: 'GET',
    url: layer,
    multiValueQueryString: {
      where: [condition],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Public parcel HTTP ' + reply.status)
  const row = parcel(reply.json(), id)
  const expected = input.address ?? input.normalized_address
  if (expected) {
    for (const [key, column] of Object.entries({
      street_number: 'HOUSENO',
      street_name: 'STREET',
      street_suffix_type: 'STRTYPE',
      street_pre_directional_text: 'PREDIR',
      street_post_directional_text: 'SUFFDIR',
      city_name: 'CITY',
      postal_code: 'ZIP5',
      unit_identifier: 'SECLOC',
    })) {
      if (clean(expected[key]) && clean(expected[key]).toUpperCase() !== clean(row['SITUS_' + column]))
        throw Error('Seed address mismatch')
    }
    if (
      (expected.state_code && expected.state_code !== 'FL') ||
      (expected.county_name && !/^Hernando(?: County)?$/i.test(expected.county_name))
    )
      throw Error('Seed jurisdiction mismatch')
  }
  await tools.capture.save('source', reply)
  if (!(row.LSALE_ORBOOK > 0 && row.LSALE_ORPAGE > 0)) throw Error('No recorded sale reference')
  const file = input.index_file ?? params?.index_file ?? (await discover(tools, row))
  if (typeof file !== 'string' || !filename.test(file))
    throw Error('Expected a published Clerk index filename')
  const url = directory + file
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Clerk index HTTP ' + response.status)
  const csv = response.text()
  if (csv.includes('\uFFFD')) throw Error('Unexpected index encoding')
  const { related } = matchIndex(row, parseIndex(csv))
  // Embed only the complete consecutive block returned by the Clerk for
  // this transaction. Do not embed the weekly file or unrelated parties.
  const first = related[0].start,
    last = related.at(-1).end
  if (related.some((r, i) => i > 0 && r.start !== related[i - 1].end))
    throw Error('Noncontiguous transaction')
  const offset = Buffer.from(csv.slice(0, first)).length
  const end = offset + Buffer.from(csv.slice(first, last)).length - 1
  const records = await tools.http.request({
    method: 'GET',
    url,
    headers: { Range: 'bytes=' + offset + '-' + end },
  })
  if (
    records.status !== 206 ||
    records.headers['content-range'] !== 'bytes ' + offset + '-' + end + '/' + response.body.length ||
    records.text() !== csv.slice(first, last)
  )
    throw Error('Clerk range differs from index')
  // The HTTP request schema omits GET headers. Preserve the inclusive byte
  // offsets in the capture name for reproducibility.
  await tools.capture.save('index-' + offset + '-' + end, records)
}
