const root = 'https://webselfservice.rivcoacr.org/Web/'
const search = 'DOCSEARCH2111S3'
const docId = /^DOC(?:\d+S\d+|C\d+|CCRIS\d+-\d+)$/
const instrument = /^\d{4}-\d{7}$/

function check(response) {
  if (response.status !== 200) throw Error('Recorder HTTP ' + response.status)
  return response.text()
}

function date(iso) {
  const [y, m, d] = iso.split('-')
  return Number(m) + '/' + Number(d) + '/' + y
}

// The public index identifies original trust deeds as type 478. Assignments,
// amendments and releases have separate codes and are not loan originations.
async function recordings({ from, to, tools }) {
  const referer = root + 'search/' + search
  const form = check(await tools.http.get(referer))
  if (!form.includes('/Web/searchPost/' + search)) throw Error('Missing recorder search form')
  const headers = { 'X-Requested-With': 'XMLHttpRequest', ajaxRequest: 'true', Referer: referer }
  const response = await tools.http.request({
    method: 'POST',
    url: root + 'searchPost/' + search,
    headers: {
      ...headers,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body:
      'field_RecordingDateID_DOT_StartDate=' +
      encodeURIComponent(date(from)) +
      '&field_RecordingDateID_DOT_EndDate=' +
      encodeURIComponent(date(to)) +
      '&field_selfservice_documentTypes-holderInput=478' +
      '&field_selfservice_documentTypes-holderValue=DEED+OF+TRUST' +
      '&field_selfservice_documentTypes-containsInput=Contains+Any&field_selfservice_documentTypes=',
  })
  const result = JSON.parse(check(response))
  const messages = Object.values(result.validationMessages ?? {}).flat()
  if (messages.length && messages.every((m) => /no (?:records|documents|results|matches)/i.test(m)))
    return []
  const pages = Number(result.totalPages)
  if (messages.length || !Number.isInteger(pages) || pages < 0)
    throw Error('Recorder could not complete the search. Try a shorter date range.')
  const records = new Map()
  let portal_total = 0
  for (let page = 1; page <= pages; page++) {
    const url = root + 'searchResults/' + search + '?page=' + page
    const $ = tools.cheerio.load(check(await tools.http.request({ url, method: 'GET', headers })))
    const count = /Showing page (\d+) of (\d+) for ([\d,]+) Total Results/i.exec(
      $.root().text().replace(/\s+/g, ' '),
    )
    if (!count || Number(count[1]) !== page || Number(count[2]) !== pages)
      throw Error('Inconsistent recorder pagination')
    portal_total = Number(count[3].replace(/,/g, ''))
    const hits = $('li.ss-search-row')
    if (!hits.length) throw Error('Missing recorder results page')
    hits.each((_, el) => {
      const document_id = $(el).attr('data-documentid')
      const heading = $(el).find('h1')
      heading.find('span[style*="line-through"]').remove()
      const title = heading.text().replace(/\s+/g, ' ').trim()
      const match = /^(\d{4}-\d{7})\s*[^\w\s]+\s*DEED OF TRUST$/.exec(title)
      if (!match || !docId.test(document_id)) throw Error('Unexpected recorder result')
      if (records.has(match[1])) throw Error('Duplicate instrument across search results')
      records.set(match[1], { request_identifier: match[1], document_id })
    })
  }
  const rows = Array.from(records.values())
  return { rows, portal_total, listed_count: rows.length, truncated: rows.length !== portal_total }
}

const publisher = 'https://legals.hsjchronicle.com'
const noticeKey = /^ORD-[A-Z0-9]+$/

async function publications(tools) {
  const res = await tools.http.get(publisher + '/notices/type/trustee-sale')
  if (res.status !== 200) throw Error('Notice index HTTP ' + res.status)
  const $ = tools.cheerio.load(res.text())
  const index = new Map()
  $('a[href^="/notices/ORD-"]').each((_, el) => {
    const key = $(el).attr('href').slice('/notices/'.length)
    const day = /(\d{4}-\d\d-\d\d)\s*$/.exec($(el).text())?.[1]
    if (!noticeKey.test(key) || !day) throw Error('Unexpected trustee notice index entry')
    index.set(key, day)
  })
  if (!index.size) throw Error('No published trustee notice index')
  return index
}

// Recording dates enumerate the recorder as before. The optional publication
// window enumerates only the newspaper's recent trustee notices. It is not a
// countywide index and publication dates are not recording dates.
export async function list({ from, to, params, tools }) {
  if (!params?.date_basis || params.date_basis === 'recording')
    return recordings({ from, to, tools })
  if (params.date_basis !== 'publication') throw Error('Unknown date basis')
  const rows = []
  for (const [key, day] of await publications(tools)) {
    if (day >= from && day <= to) rows.push({ request_identifier: key })
  }
  return rows
}

async function noticeFor(tools, key, number) {
  const response = await tools.http.get(publisher + '/notices/' + key)
  if (response.status !== 200) throw Error('Trustee notice HTTP ' + response.status)
  const $ = tools.cheerio.load(response.text())
  if (number && !$('pre').text().includes(number)) return null
  const parcel = collateral($)
  if (number && number !== parcel.number) return null
  return { response, parcel }
}

export async function fetch({ input, tools }) {
  const key = input.request_identifier
  let row, evidence
  if (noticeKey.test(key) && Object.keys(input).length === 1) {
    evidence = await noticeFor(tools, key)
    const { recorded, number } = evidence.parcel
    const result = await recordings({ from: recorded, to: recorded, tools })
    row = result.rows?.find((r) => r.request_identifier === number)
    if (!row || result.truncated) throw Error('Cannot corroborate deed in recorder index')
  } else {
    if (!docId.test(input.document_id) || !instrument.test(key) || Object.keys(input).length !== 2)
      throw Error('Expected an unchanged recorder or trustee notice list row')
    row = input
  }
  const { document_id, request_identifier } = row
  const response = await tools.http.get(root + 'document/' + document_id + '?search=' + search)
  const $ = tools.cheerio.load(check(response))
  const type = $('#documentIndexingInformation > ul li.ui-li-static').first().text().trim()
  const cells = $('#documentPresentation td')
  const number = cells.first().text().replace(/\s+/g, ' ').trim()
  const date = /Recording Date:\s*(\d\d)\/(\d\d)\/(\d{4})/.exec(cells.eq(1).text())
  if (type !== 'DEED OF TRUST' || number !== 'Document Number: ' + request_identifier || !date)
    throw Error('Recorder detail did not match the requested deed of trust')
  await tools.capture.save('instrument', response)
  if (!evidence) {
    for (const code of (await publications(tools)).keys()) {
      const hit = await noticeFor(tools, code, request_identifier)
      if (!hit) continue
      if (evidence) throw Error('Multiple notices for this instrument')
      evidence = hit
    }
  }
  if (!evidence)
    throw Error('Recorder index has no collateral and no matching published notice was found')
  if (evidence.parcel.recorded !== date[3] + '-' + date[1] + '-' + date[2])
    throw Error('Notice recording date differs from recorder')
  await tools.capture.save('notice', evidence.response)
  await siteAddress(evidence.parcel.apn, tools)
}
// Accept a single original deed and collateral description. Neither the
// trustee's office nor the auction venue identifies the mortgaged property.
function collateral($) {
  const body = $('pre')
  const text = body.text().replace(/\s+/g, ' ').trim()
  const recordings = [
    ...text.matchAll(
      /Deed of Trust recorded (\d{1,2})\/(\d{1,2})\/(\d{4}),? as Instrument No\. (\d{4}-\d{7})(?!\d)[^.;]{0,120}Recorder of Riverside County, California/gi,
    ),
  ]
  const ids = new Set(
    [...text.matchAll(/\bA\.?P\.?N\.?:\s*(\d{3}-\d{3}-\d{3})(?![-\d])/gi)].map((m) => m[1]),
  )
  const sites = [
    ...text.matchAll(
      /Street Address or other common designation of real property:\s*(\d[^,;]{1,120}),\s*CA(?:LIFORNIA)?\s+(\d{5})(?!\d)/gi,
    ),
  ]
  if (
    body.length !== 1 ||
    text.match(/NOTICE OF TRUSTEE['’]S SALE/gi)?.length !== 1 ||
    recordings.length !== 1 ||
    ids.size !== 1 ||
    sites.length !== 1
  )
    throw Error('Missing or ambiguous original deed, APN or collateral address')
  const [, month, day, year, number] = recordings[0]
  const recorded = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0')
  const trustors = /Trustor:\s*(.+?) Duly Appointed Trustee:/i.exec(text)?.[1]
  const trustee = /Duly Appointed Trustee:\s*(.{1,130}?)\s*Deed of Trust Recorded/i
    .exec(text)?.[1]
    ?.split(' FKA ')[0]
  const header = /Property Address:\s*([^,]+),\s*([^,]+),\s*CA (\d{5})/i.exec(text)
  return {
    apn: [...ids][0].replace(/-/g, ''),
    number,
    recorded,
    trustee,
    trustors,
    location: sites[0][1],
    zip: sites[0][2],
    header,
  }
}

async function siteAddress(id, tools) {
  const url =
    'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' +
    '?f=json&where=apn%3D%27' +
    id +
    '%27&returnGeometry=false' +
    '&outFields=apn,street_number,street_predirection,street_name,street_type,street_suffix,unit_number,zip_code,city'
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Expected one matching parcel situs')
  await tools.capture.save('situs', response)
}
