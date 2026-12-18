const service = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/FEEDS/DCRA/FeatureServer/'
const layers = {
  2009: 12,
  2010: 11,
  2011: 10,
  2012: 7,
  2013: 6,
  2014: 5,
  2015: 25,
  2016: 24,
  2017: 37,
  2018: 9,
  2019: 8,
  2020: 2,
  2021: 3,
  2022: 14,
  2023: 15,
  2024: 16,
  2025: 17,
  2026: 18,
}
const types = "PERMIT_TYPE_NAME IN ('CONSTRUCTION','SUPPLEMENTAL','POST CARD')"
function endpoint(date) {
  const layer = layers[date.slice(0, 4)]
  if (!layer) throw Error('Outside published DC annual layers')
  return service + layer + '/query'
}
function validDate(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Expected issue date')
  return d
}
const next = (d) => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)
function range(start, end) {
  return types + " AND ISSUE_DATE >= DATE '" + start + "' AND ISSUE_DATE < DATE '" + next(end) + "'"
}
function listed(a) {
  if (
    !Number.isSafeInteger(a.ISSUE_DATE) ||
    typeof a.PERMIT_ID !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,60}$/i.test(a.PERMIT_ID) ||
    !['CONSTRUCTION', 'SUPPLEMENTAL', 'POST CARD'].includes(a.PERMIT_TYPE_NAME)
  )
    throw Error('Missing permit number, issue date or type')
  // ArcGIS DATE filters use the service's Eastern time. Older layers include evening times.
  // All supported years use US daylight time from the second March Sunday to the first November Sunday.
  const ms = a.ISSUE_DATE
  const year = new Date(ms).getUTCFullYear()
  const sunday = (month, day, hour) => {
    const t = Date.UTC(year, month, day, hour)
    return t + ((7 - new Date(t).getUTCDay()) % 7) * 86400000
  }
  const offset = ms >= sunday(2, 8, 7) && ms < sunday(10, 1, 6) ? 4 : 5
  const issue_date = new Date(ms - offset * 3600000).toISOString().slice(0, 10)
  return { request_identifier: a.PERMIT_ID, issue_date }
}
function selector(id, date) {
  return range(date, date) + " AND PERMIT_ID = '" + id + "'"
}
function permit(body, id, date) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw Error('Missing or ambiguous permit')
  const a = body.features[0].attributes
  const r = listed(a)
  if (r.request_identifier !== id || r.issue_date !== date)
    throw Error('Conflicting permit number or date')
  return a
}

async function query(tools, date, where, fields, options = {}) {
  const response = await tools.http.request({
    url: endpoint(date),
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      f: ['json'],
      returnGeometry: ['false'],
      ...options,
    },
  })
  if (response.status !== 200) throw Error('DC permit HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || validDate(from) > validDate(to))
    throw Error('Supply only an inclusive date range')
  const rows = [],
    seen = new Set()
  for (let start = from; start <= to; ) {
    const yearEnd = start.slice(0, 4) + '-12-31',
      end = to < yearEnd ? to : yearEnd
    let last = 0
    for (;;) {
      const response = await query(
        tools,
        start,
        range(start, end) + ' AND OBJECTID > ' + last,
        'OBJECTID,PERMIT_ID,ISSUE_DATE,PERMIT_TYPE_NAME',
        { orderByFields: ['OBJECTID ASC'] },
      )
      const j = response.json()
      if (j.error || !Array.isArray(j.features) || (j.exceededTransferLimit && !j.features.length))
        throw Error('Incomplete DC permit list')
      for (const { attributes: a } of j.features) {
        const r = listed(a)
        if (
          r.issue_date < start ||
          r.issue_date > end ||
          !Number.isSafeInteger(a.OBJECTID) ||
          a.OBJECTID <= last ||
          seen.has(r.request_identifier)
        )
          throw Error('Duplicate, unordered or out-of-range permit')
        rows.push(r)
        seen.add(r.request_identifier)
        last = a.OBJECTID
      }
      if (!j.exceededTransferLimit) break
    }
    start = next(end)
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).sort().join(',') !== 'issue_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,60}$/i.test(input.request_identifier)
  )
    throw Error('Only a listed permit is accepted')
  const id = input.request_identifier,
    date = validDate(input.issue_date)
  const r = await query(tools, date, selector(id, date), '*')
  const row = permit(r.json(), id, date)
  if (/[?&](?:param|token|key|session|signature|password)=/i.test(row.DESC_OF_WORK || ''))
    throw Error('Permit contains a parameterized access link')
  await tools.capture.save('permit', r)
}
