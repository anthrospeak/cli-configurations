// Nashua dbo.BuildingPermits is the underlying table, without the spatial
// view's card joins. NAS_IssueStatusDate is a UTC calendar date.
const source = 'permits'
const url =
  'https://services1.arcgis.com/WwJAqA4K2ienzdKW/arcgis/rest/services/Bldg_Permits/FeatureServer/1/query'
const fields =
  'ProjectNumber,SpecificLocation,PermitType,ImprovementTypeDesc,Status,NAS_IssueStatusDate,Issue_Year'
const key = 'ProjectNumber'
const valid = (id) => typeof id === 'string' && /^\d{2}-\d{1,8}(?:-\d{1,4})?$/.test(id)
function date(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(a) {
  const ms = a?.NAS_IssueStatusDate
  if (!Number.isSafeInteger(ms) || ms % 86400000 !== 0 || ms < 946684800000 || ms > 4102358400000)
    return null
  const s = new Date(ms).toISOString().slice(0, 10)
  return a.Issue_Year === Number(s.slice(0, 4)) ? s : null
}
function windowFilter(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "NAS_IssueStatusDate >= DATE '" + from + "' AND NAS_IssueStatusDate < DATE '" + next + "'"
}
function select(id, issued) {
  return {
    where: ["ProjectNumber='" + id + "' AND " + windowFilter(issued, issued)],
    returnGeometry: ['false'],
  }
}
function identity(a, id, issued) {
  return date(issued) && day(a) === issued && a.ProjectNumber === id
}
function request(id, issued) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id, issued),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id, issued)
  )
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !date(from) || !date(to) || from > to)
    throw Error('INVALID_DATE_RANGE')
  async function query(options) {
    const res = await tools.http.request({
      method: 'GET',
      url,
      multiValueQueryString: { where: [windowFilter(from, to)], f: ['json'], ...options },
    })
    if (res.status !== 200) throw Error('LIST_UNAVAILABLE')
    const data = res.json()
    if (!data || data.error) throw Error('LIST_UNAVAILABLE')
    return data
  }
  const { count } = await query({ returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_PERMIT_COUNT')
  const rows = [],
    seen = new Set()
  for (let offset = 0; offset < count; offset += 500) {
    const page = await query({
      outFields: ['ProjectNumber,NAS_IssueStatusDate,Issue_Year'],
      orderByFields: ['NAS_IssueStatusDate ASC,ProjectNumber ASC'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
      returnGeometry: ['false'],
    })
    if (
      !Array.isArray(page.features) ||
      page.features.length !== Math.min(count - offset, 500) ||
      (page.exceededTransferLimit && offset + 500 >= count)
    )
      throw Error('INCOMPLETE_LIST')
    for (const row of page.features) {
      const a = row?.attributes,
        id = a?.ProjectNumber,
        issued = day(a)
      if (!valid(id) || !issued || issued < from || issued > to || seen.has(id))
        throw Error('INVALID_LIST_ROW')
      seen.add(id)
      rows.push({ request_identifier: id, issued })
    }
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued
  if (
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issued,request_identifier' ||
    !date(issued)
  )
    throw Error('INVALID_LIST_ROW')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_INPUT')
  const res = await tools.http.request(request(id, issued))
  if (res.status !== 200 || !exact(res.json(), id, issued)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save(source, res)
}
