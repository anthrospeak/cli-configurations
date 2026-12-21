// City of Columbia Access Portal. Use its public search template, which includes
// defaults for every module even when the search is limited to permits.
const base = 'https://cityofcolumbiasc-energovweb.tylerhost.net/apps/selfservice/api/energov/search/'
const headers = {
  tenantId: '1',
  tenantName: 'ColumbiaSCProd',
  'Tyler-TenantUrl': 'ColumbiaSCProd',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const number = /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/
const day = /^\d{4}-\d\d-\d\d$/
const parcel = /^R?\d{5}-\d{2}-\d{2}[A-Z]?$/
function eligible(row) {
  // The city also serves addresses outside Richland. Require its published
  // 5-2-2 tax map number and the permit's own primary site address.
  return (
    typeof row.MainParcel === 'string' &&
    parcel.test(row.MainParcel) &&
    !/^R?00000-00-00$/.test(row.MainParcel) &&
    row.Address?.IsMain === true &&
    row.Address.AddressTypeName === 'Site Address'
  )
}
function noSelectors(params) {
  if (params && Object.keys(params).length) throw Error('No permit parameters supported')
}
async function criteria(tools) {
  const response = await tools.http.request({ url: base + 'criteria', method: 'GET', headers })
  if (response.status !== 200 || !response.json().Result?.PermitCriteria)
    throw Error('Permit search template unavailable')
  return response.json().Result
}
async function search(tools, json) {
  const response = await tools.http.request({
    method: 'POST',
    url: base + 'search',
    headers: { ...headers, 'content-type': 'application/json' },
    json,
  })
  if (response.status !== 200) throw Error('Columbia search HTTP ' + response.status)
  const { Success, Result: result } = response.json()
  if (
    !Success ||
    !Array.isArray(result?.EntityResults) ||
    !Number.isInteger(result.TotalFound) ||
    result.TotalFound < 0 ||
    // Advanced date searches leave PermitsFound at zero. Validate ModuleName on every row.
    (json.SearchModule === 1 && result.PermitsFound !== result.TotalFound) ||
    !Number.isInteger(result.TotalPages) ||
    result.EntityResults.some((row) => row.ModuleName !== 2)
  )
    throw Error('Invalid permit results')
  return { response, result }
}

export async function list({ from, to, params, tools }) {
  noSelectors(params)
  if (!day.test(from) || !day.test(to) || from > to) throw Error('Expected an issue date range')
  const template = await criteria(tools)
  const pending = []
  const seen = new Set()
  const size = 50
  let total,
    pages = 1
  for (let page = 1; page <= pages; page++) {
    const paging = { PageNumber: page, PageSize: size, SortBy: 'PermitNumber.keyword', SortAscending: true }
    const { result } = await search(tools, {
      ...template,
      ...paging,
      FilterModule: 2,
      SearchModule: 2,
      PermitCriteria: {
        ...template.PermitCriteria,
        ...paging,
        PermitTypeId: 'none',
        PermitStatusId: 'none',
        IssueDateFrom: from + 'T00:00:00',
        IssueDateTo: to + 'T23:59:59.999',
      },
    })
    total ??= result.TotalFound
    pages = Math.ceil(total / size)
    if (
      result.TotalFound !== total ||
      (total && pages !== result.TotalPages) ||
      result.EntityResults.length !== Math.min(size, total - seen.size)
    )
      throw Error('Incomplete or changing permit search')
    for (const row of result.EntityResults) {
      const date = row.IssueDate?.slice(0, 10)
      if (!guid.test(row.CaseId) || seen.has(row.CaseId) || !day.test(date) || date < from || date > to)
        throw Error('Duplicate or out-of-range permit')
      seen.add(row.CaseId)
      if (!eligible(row)) continue
      if (!number.test(row.CaseNumber)) throw Error('Invalid permit number')
      pending.push({ request_identifier: row.CaseId, permit_number: row.CaseNumber, issue_date: date })
    }
  }
  if (seen.size !== total) throw Error('Truncated search')
  return pending
}

export async function fetch({ input, params, tools }) {
  noSelectors(params)
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issue_date,permit_number,request_identifier' ||
    Object.values(input).some((v) => typeof v !== 'string') ||
    !guid.test(input.request_identifier) ||
    !number.test(input.permit_number) ||
    !day.test(input.issue_date)
  )
    throw Error('Expected a listed permit')
  const template = await criteria(tools)
  const { response, result } = await search(tools, {
    ...template,
    SearchModule: 1,
    FilterModule: 2,
    Keyword: input.permit_number,
    ExactMatch: true,
    SearchMainAddress: false,
    PageNumber: 1,
    PageSize: 50,
  })
  const [row] = result.EntityResults
  if (
    result.TotalFound !== 1 ||
    result.TotalPages !== 1 ||
    result.EntityResults.length !== 1 ||
    row.CaseId !== input.request_identifier ||
    row.CaseNumber !== input.permit_number ||
    row.IssueDate?.slice(0, 10) !== input.issue_date ||
    !eligible(row)
  )
    throw Error('Missing or conflicting listed permit')
  // Preserve the public tenant routing headers alongside the unmodified response.
  await tools.capture.save('permit-' + row.CaseId, {
    ...response,
    request: { ...response.request, headers: { ...response.request.headers, ...headers } },
  })
}
