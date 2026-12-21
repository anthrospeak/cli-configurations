// Wisconsin State Cartographer's Office / DOA-WLIP V12 via Esri ArcGIS.
// https://www.sco.wisc.edu/parcels/data/ • https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0/query'
const fields =
  'CONAME,PARCELFIPS,STATE,STATEID,PARCELID,SITEADRESS,SITEADRESS_STAND,ADDNUMPREFIX,ADDNUM,ADDNUMSUFFIX,PREFIX,STREETNAME,STREETTYPE,SUFFIX,UNITTYPE,UNITID,PLACENAME,ZIPCODE,ZIP4,LONGITUDE,LATITUDE,DEEDACRES,PROPCLASS,TAXROLLYEAR,LNDVALUE,IMPVALUE,CNTASSDVALUE,ESTFMKVALUE,NETPRPTA,GRSPRPTA'
const valid = (id) => typeof id === 'string' && /^\d{10}$/.test(id) && id !== '0000000000'
function query(id) {
  return {
    where: ["CONAME='MILWAUKEE' AND PARCELID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const a = data.features[0]?.attributes
  if (
    a?.PARCELID !== id ||
    a.STATEID !== '079' + id ||
    a.STATE !== 'WI' ||
    a.CONAME !== 'MILWAUKEE' ||
    a.PARCELFIPS !== '079' ||
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
  )
    return null
  return a
}

// City of Milwaukee WebPro. Exact tax key search, then its one public card.
// Do not request summary, mailing or owner details.
const cityBase = 'https://assessments.milwaukee.gov/'
const pages = { search: 'SearchResults', values: 'g_previous', sales: 'g_sales' }
function webRequest(name, key) {
  return {
    method: 'GET',
    url: cityBase + pages[name] + '.asp',
    multiValueQueryString:
      name === 'search' ? { SearchParcel: [key] } : { AccountNumber: [key], Card: ['1'] },
  }
}
function account($, id) {
  const rows = $('#T1 tbody tr')
  const a = rows.find('td:first-child a')
  const m = /^Summary\.asp\?AccountNumber=(\d+)&Card=1$/.exec(a.attr('href') || '')
  if (
    rows.length !== 1 ||
    a.length !== 1 ||
    a.text().trim() !== id ||
    !m ||
    rows.find('td').length !== 10 ||
    $('#T1 th').first().text().trim() !== 'Taxkey' ||
    $('#T1 th').eq(1).text().trim() !== 'Location'
  )
    return null
  return m[1]
}
function historyPage($, name, key) {
  const title = name === 'sales' ? 'Sales history' : 'Previous assessments'
  const links = $('a[href]')
    .toArray()
    .map((el) => $(el).attr('href'))
    .filter((s) => /^summary\.asp\?/i.test(s))
  return (
    $('h1').text().trim() === title &&
    links.length === 1 &&
    links[0].toLowerCase() === 'summary.asp?accountnumber=' + key + '&card=1'
  )
}

function matches(r, expected) {
  const q = r?.multiValueQueryString,
    e = expected.multiValueQueryString
  return (
    r?.method === 'GET' &&
    r.url === expected.url &&
    Object.keys(r).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(e).length &&
    Object.entries(e).every(([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v)
  )
}
const parcelRequest = (id) => ({ method: 'GET', url, multiValueQueryString: query(id) })

// The Sales History schema has a single sale slot. Split chronologically.
// A sale date is a work discriminator, not a verified instrument identity.
function events($) {
  const headers = $('table.data-table thead th')
    .toArray()
    .map((e) => $(e).text().trim())
  if (headers.join('|') !== 'Sale date|Sale price|Legal reference|Grantor|Land use code at sale')
    return null
  const sales = []
  for (const [i, tr] of $('table.data-table tbody tr').toArray().entries()) {
    const cells = $(tr).find('td')
    if (cells.length !== 5) return null
    const date = cells.eq(0).text().trim()
    if (
      date === '1/1/1900' &&
      cells.eq(1).text().trim() === '0' &&
      /^0+$/.test(cells.eq(2).text().trim())
    )
      continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!m) return null
    const day = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
    const time = Date.UTC(+m[3], +m[1] - 1, +m[2])
    if (
      time > Date.now() ||
      +m[3] < 1800 ||
      new Date(time).toISOString().slice(0, 10) !== day ||
      ['1900-01-01', '1899-12-30', '1970-01-01'].includes(day) ||
      sales.some((s) => s.day === day)
    )
      return null
    sales.push({ day, i })
  }
  return sales.sort((a, b) => a.day.localeCompare(b.day))
}

import { load } from 'cheerio'
export async function assemble({ dataset, sources, tools, emit }) {
  const history = { assessments: 'values', events: 'sales' }[dataset.id]
  if (!history) throw Error('INVALID_DATASET')
  const parcels = new Map()
  for (const input of sources.parcels) {
    const [c] = input.captures
    const id = /^CONAME='MILWAUKEE' AND PARCELID='(\d{10})'$/.exec(
      c?.request?.multiValueQueryString?.where?.[0],
    )?.[1]
    if (
      !valid(id) ||
      input.captures.length !== 1 ||
      c.name !== 'parcel' ||
      !matches(c.request, parcelRequest(id)) ||
      (input.source_http_request && !matches(input.source_http_request, parcelRequest(id))) ||
      !consistent(input, id) ||
      parcels.has(id)
    )
      throw Error('INVALID_PARCEL_SOURCE')
    const a = parcel(JSON.parse(tools.readText(c)), id)
    if (!a || a.PLACENAME !== 'CITY OF MILWAUKEE') throw Error('NOT_CITY_PARCEL')
    parcels.set(id, c)
  }
  for (const input of sources.assessor) {
    const search = input.captures.find((c) => c.name === 'search')
    const detail = input.captures.find((c) => c.name === history)
    const id = search?.request?.multiValueQueryString?.SearchParcel?.[0]
    if (
      !valid(id) ||
      !consistent(input, id) ||
      !parcels.has(id) ||
      input.captures
        .map((c) => c.name)
        .sort()
        .join() !== 'sales,search,values' ||
      !matches(search.request, webRequest('search', id))
    )
      throw Error('INVALID_CITY_SOURCE')
    const key = account(load(tools.readText(search)), id)
    const $ = load(tools.readText(detail))
    if (!key || !matches(detail.request, webRequest(history, key)) || !historyPage($, history, key))
      throw Error('INVALID_HISTORY')
    const rows = history === 'sales' ? events($) : []
    if (!rows) throw Error('AMBIGUOUS_SALES')
    const keys = rows.length ? rows.map((r) => id + '_' + r.day) : [id]
    for (const record_key of keys)
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: [parcels.get(id), search, detail].map((from) => ({ name: from.name, from })),
      })
    parcels.delete(id)
  }
  if (parcels.size) throw Error('MISSING_ASSESSOR')
}
function consistent(input, id) {
  return (
    (input.request_identifier == null || input.request_identifier === id) &&
    (input.parcel == null || input.parcel.parcel_identifier === id)
  )
}
