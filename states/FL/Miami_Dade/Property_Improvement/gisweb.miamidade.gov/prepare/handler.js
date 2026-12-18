const endpoint = 'https://gisweb.miamidade.gov/arcgis/rest/services/MD_LandInformation/MapServer/1/query'
function validDay(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}
function permitRows(data) {
  if (data.error || !Array.isArray(data.features)) throw Error('Missing county building permit results')
  return data.features.map(({ attributes: a }) => {
    if (!Number.isSafeInteger(a?.ID) || a.ID <= 0 || !Number.isSafeInteger(a.ISSUDATE))
      throw Error('Missing permit number or issue date')
    return {
      request_identifier: String(a.ID),
      issue_date: new Date(a.ISSUDATE).toISOString().slice(0, 10),
    }
  })
}
function verify(data, id, date) {
  const rows = permitRows(data)
  if (
    data.exceededTransferLimit ||
    rows.length !== 1 ||
    rows[0].request_identifier !== id ||
    rows[0].issue_date !== date
  )
    throw Error('Missing, duplicate or changed Miami-Dade permit')
  return data.features[0].attributes
}

async function query(tools, fields) {
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: Object.fromEntries(
      Object.entries({ ...fields, returnGeometry: 'false', f: 'json' }).map(([key, value]) => [
        key,
        [value],
      ]),
    ),
  })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  return response
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params ?? {}).length || !validDay(from) || !validDay(to) || from > to)
    throw Error('Expected an inclusive issue date range only')
  const rows = [],
    seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    const next = new Date(t + 86400000).toISOString().slice(0, 10)
    let offset = 0
    while (true) {
      const data = (
        await query(tools, {
          where: "ISSUDATE >= DATE '" + day + "' AND ISSUDATE < DATE '" + next + "'",
          outFields: 'ID,ISSUDATE',
          orderByFields: 'ID,OBJECTID',
          resultOffset: String(offset),
          resultRecordCount: '1000',
        })
      ).json()
      const page = permitRows(data)
      for (const row of page) {
        if (row.issue_date !== day || seen.has(row.request_identifier))
          throw Error('Conflicting issue date or duplicate permit number')
        seen.add(row.request_identifier)
        rows.push(row)
      }
      if (!data.exceededTransferLimit) break
      if (!page.length) throw Error('Incomplete permit page')
      offset += page.length
    }
  }
  return { rows }
}
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'issue_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{0,14}$/.test(input.request_identifier) ||
    !validDay(input.issue_date)
  )
    throw Error('Expected the original dated permit row')
  const response = await query(tools, { where: 'ID=' + input.request_identifier, outFields: '*' })
  verify(response.json(), input.request_identifier, input.issue_date)
  await tools.capture.save('permit', response)
}
