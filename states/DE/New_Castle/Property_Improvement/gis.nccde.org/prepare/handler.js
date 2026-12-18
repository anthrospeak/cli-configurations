const url = 'https://gis.nccde.org/agsserver/rest/services/CustomMaps/Permits/MapServer/3/query'
const dateOf = (ms) => {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit timestamp')
  return new Date(ms).toISOString().slice(0, 10)
}
function item(a) {
  if (
    !Number.isSafeInteger(a.APKEY) ||
    a.APKEY < 1 ||
    typeof a.APNO !== 'string' ||
    !/^ *[A-Z0-9][A-Z0-9.-]* *$/.test(a.APNO)
  )
    throw Error('Invalid permit key or number')
  dateOf(a.ISSDTTM)
  return { request_identifier: String(a.APKEY), APNO: a.APNO, ISSDTTM: a.ISSDTTM }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query')
  return data.features.map((f) => f.attributes)
}
const query = (where, fields = '*') => ({
  where: [where],
  outFields: [fields],
  returnGeometry: ['false'],
  f: ['json'],
})
function selector(a) {
  const timestamp = new Date(a.ISSDTTM).toISOString().slice(0, 19).replace('T', ' ')
  return (
    'APKEY=' + a.request_identifier + " AND APNO='" + a.APNO + "' AND ISSDTTM=TIMESTAMP '" + timestamp + "'"
  )
}
async function request(tools, q) {
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
  if (response.status !== 200) throw Error('New Castle permits HTTP ' + response.status)
  return { response, records: rows(response.json()) }
}
export async function list({ tools, from, to, params }) {
  const day = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && dateOf(Date.parse(s)) === s
  if (!day(from) || !day(to) || to < from || Object.keys(params ?? {}).length)
    throw Error('Only inclusive permit issue dates accepted')
  const output = [],
    seen = new Map()
  for (let d = from; d <= to; ) {
    const end = dateOf(Date.parse(d) + 86400000)
    const where = "ISSDTTM >= TIMESTAMP '" + d + " 00:00:00' AND ISSDTTM < TIMESTAMP '" + end + " 00:00:00'"
    const { records } = await request(tools, query(where, 'APKEY,APNO,ISSDTTM'))
    for (const a of records) {
      const row = item(a)
      // A permit can appear at multiple GIS points. Emit its identity once.
      const prior = seen.get(row.request_identifier)
      if (dateOf(a.ISSDTTM) !== d || (prior && JSON.stringify(prior) !== JSON.stringify(row)))
        throw Error('Conflicting permit identity or issue date')
      if (prior) continue
      seen.set(row.request_identifier, row)
      output.push(row)
    }
    d = end
  }
  return output.sort(
    (a, b) => a.ISSDTTM - b.ISSDTTM || Number(a.request_identifier) - Number(b.request_identifier),
  )
}
export async function fetch({ tools, input, params }) {
  if (
    !input ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'APNO,ISSDTTM,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    item({ ...input, APKEY: Number(input.request_identifier) }).request_identifier !==
      input.request_identifier
  )
    throw Error('Expected an unchanged list row')
  const { response, records } = await request(tools, query(selector(input)))
  if (
    records.length !== 1 ||
    JSON.stringify(item(records[0])) !==
      JSON.stringify({
        request_identifier: input.request_identifier,
        APNO: input.APNO,
        ISSDTTM: input.ISSDTTM,
      })
  )
    throw Error('Permit identity or timestamp conflict')
  await tools.capture.save('record', response)
}
