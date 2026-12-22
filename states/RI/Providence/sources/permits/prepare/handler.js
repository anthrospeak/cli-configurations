// City of Providence Department of Inspections and Standards, issued records only.
const url = 'https://data.providenceri.gov/resource/ufmm-rbej.json'
const fields = 'permitnum,issueddate,pin,originaladdress1,originalcity,originalstate,originalzip,permittype,permittypemapped,statuscurrent,applieddate,completeddate'
function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'Z')) && new Date(value + 'Z').toISOString() === value + 'Z'
}
function selector(row) {
  return Object.keys(row || {}).sort().join() === 'issueddate,permitnum' &&
    timestamp(row.issueddate) && typeof row.permitnum === 'string' &&
    /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.permitnum) && row.permitnum.length <= 64
}
function query(row) {
  return {$select: [fields], permitnum: [row.permitnum], issueddate: [row.issueddate], $limit: ['2']}
}
function matches(rows, row) {
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.permitnum === row.permitnum &&
    rows[0].issueddate === row.issueddate && Object.keys(rows[0]).every(k => fields.split(',').includes(k))
}

export async function list({from, to, params, tools}) {
  if (Object.keys(params || {}).length || from > to ||
      ![from, to].every(day => timestamp(day + 'T00:00:00.000'))) throw Error('INVALID_DATES')
  const res = await tools.http.request({url, method: 'GET', multiValueQueryString: {
    $select: ['permitnum,issueddate'],
    $where: [`issueddate between '${from}T00:00:00.000' and '${to}T23:59:59.999'`],
    $order: ['issueddate,permitnum'], $limit: ['1000'],
  }})
  if (res.status !== 200) throw Error('LIST_HTTP_ERROR')
  const rows = res.json()
  if (!Array.isArray(rows) || rows.length >= 1000) throw Error('NARROW_DATE_WINDOW')
  const seen = new Set()
  for (const row of rows) {
    if (!selector(row) || row.issueddate.slice(0, 10) < from ||
        row.issueddate.slice(0, 10) > to || seen.has(row.permitnum)) throw Error('INVALID_LIST_ROW')
    seen.add(row.permitnum)
  }
  return rows
}

export async function fetch({input, params, tools}) {
  if (Object.keys(params || {}).length || !selector(input)) throw Error('INVALID_LIST_INPUT')
  const res = await tools.http.request({url, method: 'GET', multiValueQueryString: query(input)})
  if (res.status !== 200) throw Error('PERMIT_HTTP_ERROR')
  if (!matches(res.json(), input)) throw Error('EXPECTED_SINGLE_PROJECTED_PERMIT')
  await tools.capture.save('permit', res)
}
