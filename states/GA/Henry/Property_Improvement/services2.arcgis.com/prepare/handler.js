// City of McDonough 2024 building permits, published by the City as the public
// ArcGIS layer 2024_ALL_BUILDING_PERMITS_WFL1_view. The layer covers 2024 only.
// Its date column is named ISSUE_DATE but labelled "Application Date", and the item
// describes the layer as permits "applied and issued" in 2024. List by that column only.
const url =
  'https://services2.arcgis.com/dgx32BVRbJalzueU/arcgis/rest/services/2024_ALL_BUILDING_PERMITS_WFL1_view/FeatureServer/0/query'
// Business tax certificates and plan or plat reviews are not property improvement permits.
const excluded = ['OCCUPATIONAL TAX', 'PLAN/PLAT REVIEWS']
const day = /^\d{4}-\d\d-\d\d$/
const project = /^\d{1,6}$/
const mdy = /^([1-9]|1[0-2])\/([1-9]|[12]\d|3[01])\/(\d{4})$/
const iso = (text) => {
  const m = mdy.exec(text)
  if (!m) throw Error('Unexpected permit date')
  const v = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (new Date(v).toISOString().slice(0, 10) !== v) throw Error('Unexpected permit date')
  return v
}
const text = (v) => {
  const [y, m, d] = v.split('-')
  return +m + '/' + +d + '/' + y
}
async function query(tools, where, outFields) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: [outFields],
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'],
      resultRecordCount: ['2000'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('McDonough permits HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or truncated McDonough permit result')
  return { response, rows: data.features.map((f) => f.attributes) }
}
function check(input) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'ISSUE_DATE,PROJECT' ||
    typeof input.PROJECT !== 'string' ||
    !project.test(input.PROJECT) ||
    typeof input.ISSUE_DATE !== 'string'
  )
    throw Error('Expected one listed McDonough permit')
  iso(input.ISSUE_DATE)
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    ![from, to].every(
      (s) => typeof s === 'string' && day.test(s) && new Date(s).toISOString().slice(0, 10) === s,
    ) ||
    from > to
  )
    throw Error('Expected dates only')
  // The column is M/D/YYYY text, so ask for each day in the window by its exact text.
  const days = []
  for (let d = from; d <= to; d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10))
    if (d >= '2024-01-01' && d <= '2024-12-31') days.push(d)
  const rows = []
  const seen = new Set()
  let total = 0
  for (let i = 0; i < days.length; i += 31) {
    const chunk = days.slice(i, i + 31)
    const { rows: found } = await query(
      tools,
      'ISSUE_DATE IN (' + chunk.map((d) => "'" + text(d) + "'").join(',') + ')',
      'OBJECTID,PROJECT,ISSUE_DATE,PermitType',
    )
    total += found.length
    for (const r of found) {
      const row = { PROJECT: r.PROJECT, ISSUE_DATE: r.ISSUE_DATE }
      check(row)
      const date = iso(r.ISSUE_DATE)
      if (!chunk.includes(date) || seen.has(r.PROJECT))
        throw Error('Out-of-range or duplicate permit')
      seen.add(r.PROJECT)
      if (excluded.includes(String(r.PermitType ?? '').trim())) continue
      rows.push(row)
    }
  }
  return {
    rows,
    portal_total: total,
    excluded_non_permit: total - rows.length,
    listed_count: rows.length,
    truncated: false,
    gaps: from < '2024-01-01' || to > '2024-12-31' ? ['Layer covers 2024 only'] : [],
  }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters supported')
  check(input)
  const { response, rows } = await query(tools, "PROJECT='" + input.PROJECT + "'", '*')
  if (
    rows.length !== 1 ||
    rows[0].PROJECT !== input.PROJECT ||
    rows[0].ISSUE_DATE !== input.ISSUE_DATE ||
    excluded.includes(String(rows[0].PermitType ?? '').trim())
  )
    throw Error('McDonough permit missing, duplicated or changed')
  await tools.capture.save('permit', response)
}
