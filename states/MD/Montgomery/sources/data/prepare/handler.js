const sources = {
  'm88u-pqki': 'BUILDING RESIDENTIAL PERMIT',
  'i26v-w6bd': 'COMMERCIAL BUILDING',
}
function url(dataset) {
  if (!Object.hasOwn(sources, dataset)) throw Error('Invalid permit dataset')
  return 'https://data.montgomerycountymd.gov/resource/' + dataset + '.json'
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected a calendar day')
  return s
}

function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(s)
  )
    throw Error('Invalid DPS timestamp')
  return date(s.slice(0, 10))
}
function number(s) {
  if (typeof s !== 'string' || !/^[1-9]\d{3,7}$/.test(s)) throw Error('Invalid permit number')
  return s
}
function permit(rows, dataset, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected one DPS permit')
  const r = rows[0]
  day(r.issueddate)
  if (
    !q ||
    Object.keys(q).sort().join() !== 'issueddate,permitno' ||
    JSON.stringify(q.permitno) !== JSON.stringify([number(r.permitno)]) ||
    JSON.stringify(q.issueddate) !== JSON.stringify([r.issueddate]) ||
    r.applicationtype !== sources[dataset] ||
    r.state !== 'MD'
  )
    throw Error('Conflicting permit, date or jurisdiction')
  return r
}

async function get(tools, dataset, multiValueQueryString) {
  const reply = await tools.http.request({
    url: url(dataset),
    method: 'GET',
    multiValueQueryString,
  })
  if (reply.status !== 200) throw Error('DPS HTTP ' + reply.status)
  return reply
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(params ?? {}).length || Object.keys(extra).length || date(from) > date(to))
    throw Error('Expected only inclusive issue dates')
  const result = [],
    seen = new Set()
  for (const dataset of Object.keys(sources)) {
    for (let offset = 0; ; offset += 1000) {
      const reply = await get(tools, dataset, {
        $select: ['permitno,issueddate'],
        $where: ["issueddate between '" + from + "T00:00:00.000' and '" + to + "T23:59:59.999'"],
        $order: ['issueddate,permitno,:id'],
        $limit: ['1000'],
        $offset: [String(offset)],
      })
      const rows = reply.json()
      if (!Array.isArray(rows) || rows.length > 1000) throw Error('Unexpected permit page')
      for (const r of rows) {
        const issued = day(r.issueddate),
          id = number(r.permitno)
        if (issued < from || issued > to || seen.has(id))
          throw Error('Conflicting issue date or duplicate permit')
        seen.add(id)
        result.push({ request_identifier: id, issued: r.issueddate, dataset })
      }
      if (rows.length < 1000) break
    }
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'dataset,issued,request_identifier'
  )
    throw Error('Expected a listed DPS permit')
  day(input.issued)
  const q = { permitno: [number(input.request_identifier)], issueddate: [input.issued] }
  const res = await get(tools, input.dataset, q)
  permit(res.json(), input.dataset, q)
  await tools.capture.save('permit', res)
}
