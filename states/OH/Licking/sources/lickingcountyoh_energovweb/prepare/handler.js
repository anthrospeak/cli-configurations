const root = 'https://lickingcountyoh-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'CaseId,CaseNumber,IssueDate' ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[A-Z0-9]+(?: *- *[A-Z0-9.]+)+$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !Number.isFinite(Date.parse(row.IssueDate + 'Z')) ||
    new Date(row.IssueDate + 'Z').toISOString().slice(0, 19) !== row.IssueDate.slice(0, 19)
  )
    throw Error('Expected one issued permit row')
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const valid = id => typeof id === 'string' && /^(?!000-|999-)\d{3}-\d{6}-\d{2}\.\d{3}$/.test(id)
const bad = /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED|UNDETERMINED|NOT PROVIDED|INVALID)\b/
const directions = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line,city,zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      bad.test(city) || !/^43\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid Licking County situs')
  const parts = m[2].split(' ')
  const post = directions.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  parts.pop()
  const pre = parts.length > 1 && directions.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(p => directions.test(p) || !/[A-Z]/.test(p) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(p))) throw Error('Ambiguous street')
  return {
    street_number:m[1], street_name:parts.join(' '), street_suffix_type:suffix,
    street_pre_directional_text:pre, street_post_directional_text:post, unit_identifier:m[3] || null,
    route_number:null, city_name:city, postal_code:zip.slice(0,5), plus_four_postal_code:zip.slice(6) || null,
    county_name:'Licking', state_code:'OH', country_code:'US'
  }
}

function address(r) {
  const a = r.MainAddressInfo
  if (!a || a.AddressProtected !== false || upper(a.AddressType) !== 'LOCATION' ||
      upper(a.State) !== 'OH' || (a.Country && !/^US(A)?$/.test(upper(a.Country))) ||
      (a.County && !/^LICKING( COUNTY)?$/.test(upper(a.County))) || a.GeneralDelivery ||
      [a.AddressLine3,a.POBox,a.RuralRoute,a.ATTN,a.CompSite].some(clean) ||
      !/^[1-9]\d*[A-Z]?$/.test(upper(a.AddressLine1)) || !clean(a.AddressLine2) ||
      [a.PreDirection,a.PostDirection].some(d => clean(d) && !directions.test(upper(d))))
    throw Error('Missing or protected permit location')
  const pin = clean(r.MainParcelNumber) || clean(a.ParcelNumber)
  if ((pin && !valid(pin)) || (clean(a.ParcelNumber) && clean(a.ParcelNumber) !== pin))
    throw Error('Conflicting permit parcel')
  const street = [a.AddressLine1,a.PreDirection,a.AddressLine2,a.StreetType,a.PostDirection].map(upper).filter(Boolean).join(' ')
  const unit = upper(a.UnitOrSuite)
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || bad.test(unit) || /^0+$/.test(unit)))
    throw Error('Invalid permit unit')
  const display = [street,unit,upper(a.City),'OH',clean(a.PostalCode)].filter(Boolean).join(' ')
  if (upper(r.MainAddress).replace(/,/g,'') !== display)
    throw Error('Conflicting street, unit or locality')
  return site(street+(unit ? ' UNIT '+unit : ''),upper(a.City),clean(a.PostalCode))
}


async function request(tools, route, json) {
  const response = await tools.http.request({
    method: json ? 'POST' : 'GET',
    url: root + route,
    headers: json ? { ...tenant, 'content-type': 'application/json' } : tenant,
    ...(json ? { json } : {}),
  })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  const data = response.json()
  if (!data.Success && !(data.StatusCode === 204 && data.Result === null))
    throw Error('Permit request failed for ' + route)
  return { response, result: data.Result }
}
export async function list({ from, to, params = {}, tools }) {
  if (
    Object.keys(params).length ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    !/^\d{4}-\d\d-\d\d$/.test(to) ||
    new Date(from + 'T00:00:00Z').toISOString().slice(0, 10) !== from ||
    new Date(to + 'T00:00:00Z').toISOString().slice(0, 10) !== to ||
    from > to
  )
    throw Error('Use issue dates only')
  const { result: criteria } = await request(tools, 'search/criteria')
  if (!criteria?.PermitCriteria) throw Error('Missing search criteria')
  const rows = [],
    seen = new Set()
  let total = 0,
    excluded = 0
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  ) {
    let count
    for (let page = 1; ; page++) {
      const paging = {
        PageNumber: page,
        PageSize: 50,
        SortBy: 'PermitNumber.keyword',
        SortAscending: true,
      }
      const { result: r } = await request(tools, 'search/search', {
        ...criteria,
        ...paging,
        Keyword: '',
        ExactMatch: true,
        SearchModule: 2,
        FilterModule: 1,
        SearchMainAddress: false,
        PermitCriteria: {
          ...criteria.PermitCriteria,
          ...paging,
          PermitTypeId: 'none',
          PermitStatusId: 'none',
          IssueDateFrom: day + 'T00:00:00',
          IssueDateTo: day + 'T23:59:59.999',
        },
      })
      if (!r) {
        if (page > 1) throw Error('Missing permit page')
        break
      }
      if (
        !Number.isInteger(r.TotalFound) ||
        r.TotalFound < 0 ||
        (page > 1 && r.TotalFound !== count) ||
        !Array.isArray(r.EntityResults)
      )
        throw Error('Unexpected permit count')
      count = r.TotalFound
      if (page === 1) total += count
      for (const { CaseId, CaseNumber, IssueDate, ModuleName, CaseType } of r.EntityResults) {
        if (ModuleName !== 2 || !CaseType) throw Error('Not a permit search result')
        const row = { CaseId, CaseNumber, IssueDate }
        check(row)
        if (IssueDate.slice(0, 10) !== day || seen.has(CaseId.toLowerCase()))
          throw Error('Out-of-range or duplicate permit')
        seen.add(CaseId.toLowerCase())
        if (/certificate of occupancy|^notice\b/i.test(CaseType)) excluded++
        else rows.push(row)
      }
      if (seen.size === total) break
      if (!r.EntityResults.length || page >= r.TotalPages || seen.size > total)
        throw Error('Incomplete permit results')
    }
  }
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps: excluded ? [excluded + ' certificate(s) or notice(s) excluded from work permits'] : [],
  }
}

export async function fetch({ input, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(tools, 'permits/permitdetail', key)
  // List times are Licking local time. Detail times are UTC.
  const t = Date.parse(r?.IssueDate)
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    !/Z$/.test(r.IssueDate) ||
    y < 2007 ||
    t - hours * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    !r.MainAddress?.trim() ||
    !r.PermitType ||
    (r.MainParcelNumber?.trim() &&
      r.MainAddressInfo?.ParcelNumber?.trim() &&
      clean(r.MainParcelNumber) !== clean(r.MainAddressInfo.ParcelNumber)) ||
    !r.MainAddressInfo?.AddressLine2?.trim() ||
    !r.MainAddressInfo?.City?.trim() ||
    /\b(UNK|UNKNOWN|VACANT|NONE|NULL|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS)\b/i.test(
      r.MainAddress,
    ) ||
    !r.MainAddressInfo ||
    r.MainAddressInfo.AddressProtected
  )
    throw Error('Conflicting permit or missing public location')
  address(r)
  if (
    r.IsLoggedIn !== false ||
    r.Issued !== true ||
    /certificate of occupancy|^notice\b/i.test(r.PermitType)
  )
    throw Error('Expected an issued work permit')
  await tools.capture.save(
    ['permit', input.CaseId, input.CaseNumber, r.IssueDate]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-'),
    response,
  )
}
