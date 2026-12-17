// County Commission mortgage exhibits are discovered by legislative matter, not by parcel.
const root = 'https://pinellas.legistar.com/'
const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

async function get(tools, path) {
  const response = await tools.http.request({
    method: 'GET', url: root + path,
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' }
  })
  if (response.status !== 200) throw Error('County legislative archive HTTP ' + response.status)
  return response
}

async function exhibits(tools, { matter_id, matter_guid }) {
  if (!/^\d+$/.test(matter_id) || !guid.test(matter_guid)) throw Error('Supply matter_id and matter_guid')
  const response = await get(tools, 'LegislationDetail.aspx?GUID=' + matter_guid + '&ID=' + matter_id)
  const $ = tools.cheerio.load(response.text())
  if (!$('#ctl00_ContentPlaceHolder1_lblTitle2').length) throw Error('Missing legislative matter')
  const rows = []
  $('#ctl00_ContentPlaceHolder1_lblAttachments2 a').each((_, a) => {
    const label = $(a).text().trim()
    // Subordination exhibits can identify an earlier mortgage in their recitals.
    if (!/\b(?:mortgage|mort|subordination)\b/i.test(label) || /release|satisfaction|assignment|draft|amendment|omb[. ]?review/i.test(label)) return
    const path = $(a).attr('href')
    const match = /^View\.ashx\?M=F&ID=(\d+)&GUID=([a-f0-9-]+)(?:&G=[a-f0-9-]+)?$/i.exec(path)
    if (!match || !guid.test(match[2])) throw Error('Unexpected mortgage attachment link')
    rows.push({ matter_id, matter_guid, request_identifier: match[1], path })
  })
  return { response, rows, $ }
}

const form = obj => Object.entries(obj).map(([k,v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
async function search(tools, url, fields) {
  const response = await tools.http.request({
    method: 'POST', url, body: form(fields),
    headers: { 'User-Agent': ua, 'Content-Type': 'application/x-www-form-urlencoded' }
  })
  if (response.status !== 200) throw Error(url + ' HTTP ' + response.status)
  return response
}

// The public legislative search filters by year. Use Final Action, not file
// creation or a presumed mortgage recording date, for the inclusive bounds.
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || from.slice(0,4) !== to.slice(0,4)) throw Error('Search one calendar year at a time without parameters')
  const year = from.slice(0,4)
  const page = await get(tools, 'Legislation.aspx')
  const $ = tools.cheerio.load(page.text())
  const fields = {}
  $('input[name]').each((_, el) => {
    const type = $(el).attr('type')
    if (type === 'hidden' || type === 'text' || $(el).attr('checked')) {
      fields[$(el).attr('name')] = $(el).attr('value') || (type === 'checkbox' ? 'on' : '')
    }
  })
  const prefix = 'ctl00$ContentPlaceHolder1$'
  const index = $('#ctl00_ContentPlaceHolder1_lstYears_DropDown li').toArray().findIndex(el => $(el).text().trim() === year)
  if (index < 0 || !fields.__VIEWSTATE) throw Error('Legislative search form or year unavailable')
  fields[prefix + 'txtSearch'] = 'mortgage'
  fields[prefix + 'lstYears'] = year
  fields.ctl00_ContentPlaceHolder1_lstYears_ClientState = JSON.stringify({
    text: year, value: year, checkedIndices: [], checkedItemsText: '', logEntries: [], selectedIndex: index
  })
  fields.__EVENTTARGET = prefix + 'btnSearch'
  const results = tools.cheerio.load((await search(tools, root + 'Legislation.aspx', fields)).text())
  const total = results('.rmText').first().text().match(/^([\d,]+) records?$/i)
  const items = results('a[id$="_hypFile"]').toArray()
  if (!total || items.length !== Number(total[1].replace(/,/g,''))) throw Error('Incomplete legislative search results')
  const rows = []
  for (const a of items) {
    const cells = results(a).closest('tr').children('td')
    const date = cells.eq(4).text().trim()
    if (!date) continue
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!parts) throw Error('Invalid Final Action date')
    const iso = [parts[3], parts[1].padStart(2,'0'), parts[2].padStart(2,'0')].join('-')
    if (iso < from || iso > to) continue
    const match = /^LegislationDetail\.aspx\?ID=(\d+)&GUID=([a-f0-9-]+)/i.exec(results(a).attr('href'))
    if (!match) throw Error('Unexpected matter link')
    const matter = await exhibits(tools, { matter_id: match[1], matter_guid: match[2] })
    if (matter.$('#ctl00_ContentPlaceHolder1_lblPassed2').text().trim() !== date ||
        matter.$('#ctl00_ContentPlaceHolder1_lblFile2').text().trim() !== results(a).text().trim()) throw Error('Matter changed during search')
    for (const { path, ...identity } of matter.rows) rows.push(identity)
  }
  return rows
}

function streetKey(value) {
  const words = {
    AVENUE: 'AVE', BOULEVARD: 'BLVD', CIRCLE: 'CIR', COURT: 'CT', DRIVE: 'DR', HIGHWAY: 'HWY',
    LANE: 'LN', PARKWAY: 'PKWY', PLACE: 'PL', ROAD: 'RD', STREET: 'ST', TERRACE: 'TER',
    TRAIL: 'TRL', SOUTH: 'S', NORTH: 'N', EAST: 'E', WEST: 'W'
  }
  return value.toUpperCase().replace(/\./g,'').trim().split(/\s+/).map(part => words[part] || part).join(' ')
    .replace(/\s+(?:UNIT |APT |#\s*)/g, ' #')
}

function projectStreets(text) {
  return [...new Set([...text.matchAll(/\blocated at\s+(\d+[A-Z]?\s+[\w .#'-]{1,70}?)(?=,|\s+in\s+|\s+within\s+)/gi)]
    .map(match => streetKey(match[1])))]
}

// Search results only locate a candidate. An agenda/owner match alone never
// proves collateral. The transform must verify the exhibit independently.
async function discover(tools, $) {
  const text = $('#ctl00_ContentPlaceHolder1_divText').text().replace(/\s+/g, ' ')
  const title = $('#ctl00_ContentPlaceHolder1_lblTitle2').text().replace(/\s+/g, ' ')
  const queries = projectStreets(text).map(street => ['address', street])
  const owner = title.match(/\b(?:with|to|for) ([\w &.'-]{2,65}?),? (?:LLC|LLLP|LTD|INC)\b/i)
  if (owner) queries.push(['owner', owner[1].trim()])
  const tried = new Set()
  for (const [searchsort, input] of queries) {
    if (tried.has(input)) continue
    if (tried.size >= 4) break
    tried.add(input)
    const result = await search(tools, 'https://www.pcpao.gov/dal/quicksearch/searchProperty', {
      input, searchsort, start: 0, length: 20, draw: 1, url: 'https://www.pcpao.gov'
    })
    const data = result.json()
    if (data.recordsTotal !== 1 || data.data.length !== 1) continue
    if (searchsort === 'address' && streetKey(data.data[0][5]) !== input) continue
    const strap = tools.cheerio.load(data.data[0][0])('input[id^="select_strap_"]').attr('value')
    if (!/^\d{6}[A-Z0-9]{12}$/.test(strap)) throw Error('Invalid appraiser result')
    return { strap, result }
  }
  throw Error('No unique appraiser candidate from public agenda')
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || Object.keys(input).sort().join() !== 'matter_guid,matter_id,request_identifier' ||
      ![input.matter_guid, input.matter_id, input.request_identifier].every(v => typeof v === 'string') ||
      !/^\d+$/.test(input.request_identifier)) throw Error('Expected only legislative matter and attachment identifiers')
  const { response, rows, $ } = await exhibits(tools, input)
  const attachment = rows.find(row => row.request_identifier === input.request_identifier)
  if (!attachment) throw Error('No matching mortgage exhibit on this agenda')
  const { strap, result } = await discover(tools, $)
  const pdf = await get(tools, attachment.path)
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected recorded mortgage PDF')
  await tools.capture.save('agenda', response)
  await tools.capture.save('mortgage', pdf)
  await tools.capture.save('parcel-search', result)
  const detail = await tools.http.request({
    method: 'GET',
    url: 'https://www.pcpao.gov/property-details',
    multiValueQueryString: { s: [strap] },
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' }
  })
  if (detail.status !== 200) throw Error('Property Appraiser HTTP ' + detail.status)
  const actual = detail.text().match(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/i)?.[1]
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  const page = tools.cheerio.load(detail.text())
  if (actual !== strap || page('#pacel_no').text().trim() !== local) throw Error('Mismatched or missing Pinellas parcel')
  await tools.capture.save('property-detail', detail)
}
