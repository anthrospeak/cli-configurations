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
export async function list({ from, to, tools }) {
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

export async function fetch({ input, tools }) {
  const { document_id, request_identifier } = input
  if (!docId.test(document_id) || !instrument.test(request_identifier))
    throw Error('Supply the document ID and instrument number from prepare list')
  const response = await tools.http.get(root + 'document/' + document_id + '?search=' + search)
  const $ = tools.cheerio.load(check(response))
  const type = $('#documentIndexingInformation > ul li.ui-li-static').first().text().trim()
  const number = $('#documentPresentation td').first().text().replace(/\s+/g, ' ').trim()
  if (type !== 'DEED OF TRUST' || number !== 'Document Number: ' + request_identifier)
    throw Error('Recorder detail did not match the requested deed of trust')
  await tools.capture.save('instrument', response)

  // Date-list rows can still fetch a standalone index entry. A parcel match
  // requires both the public notice ID and the expected nine-digit APN.
  if (input.notice_id == null && input.parcel_id == null) return
  if (!/^\d{5,10}$/.test(input.notice_id) || !/^\d{9}$/.test(input.parcel_id))
    throw Error('Supply both a CNPA notice ID and a Riverside APN')
  const date = /Recording Date:\s*(\d\d)\/(\d\d)\/(\d{4})/.exec(
    $('#documentPresentation td').eq(1).text(),
  )
  if (!date) throw Error('Missing recorder date')
  const notice = await tools.http.get(
    'https://www.capublicnotice.com/advert/-notices_' + input.notice_id,
  )
  // Strip the map widget's public API keys from the embedded page.
  const html = check(notice).replace(/AIza[\w-]{35}/g, '[redacted]')
  const parcel = collateral(
    tools.cheerio.load(html),
    request_identifier,
    date[3] + '-' + date[1] + '-' + date[2],
  )
  if (parcel.apn !== input.parcel_id) throw Error('Notice does not match requested APN')
  await tools.capture.save('notice', { ...notice, encoded: encodeCapture(html) })
  await siteAddress(parcel.apn, tools)
}

// Link the original instrument, never a later modification, default notice,
// or the address of the auction venue. Only accept single-parcel notices.
function collateral($, number, recorded) {
  const body = $('p[itemprop="description"]')
  const text = body.text().replace(/\s+/g, ' ').trim()
  if (
    body.length !== 1 ||
    !/NOTICE OF TRUSTEE['’]S SALE/i.test(text) ||
    !/Recorder of Riverside County/i.test(text) ||
    !/Deed of Trust/i.test(text)
  )
    throw Error('Expected a Riverside trustee sale notice')
  const recordings = [
    ...text.matchAll(
      /(?:Deed of Trust recorded |Recorded: )(\d{1,2})\/(\d{1,2})\/(\d{4}) as Instrument No\. (\d{4}-\d{7})\b/gi,
    ),
  ]
  if (recordings.length !== 1) throw Error('Ambiguous original trust deed')
  const [, month, day, year, instrument] = recordings[0]
  if (
    instrument !== number ||
    year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0') !== recorded
  )
    throw Error('Notice instrument or recording date differs from recorder')
  const ids = [
    ...text.matchAll(
      /(?:\bAPN:|Assessor['’]s Parcel No\.\s*:)\s*(\d{3}-\d{3}-\d{3})(?= (?:NOTICE OF TRUSTEE|All bidders|Legal Description))/gi,
    ),
  ]
  const addresses = [
    ...text.matchAll(
      /(?:purported to be: |purported property address is: )([^,]+), ([^,]+), CA (\d{5})(?:-\d{4})? (?=The undersigned|Assessor['’]s Parcel)/gi,
    ),
  ]
  if (ids.length !== 1 || addresses.length !== 1) throw Error('Missing or ambiguous collateral')
  return {
    apn: ids[0][1].replace(/-/g, ''),
    street: addresses[0][1],
    city: addresses[0][2],
    zip: addresses[0][3],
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

// CLI 2.7 accepts base64 capture bytes but only decodes base64 in Buffer.
function encodeCapture(text) {
  const bytes = Buffer.from(text)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | (bytes[i + 1] << 8) | (bytes[i + 2] | 0)
    encoded += alphabet[block >>> 18] + alphabet[(block >>> 12) & 63]
    encoded += i + 1 < bytes.length ? alphabet[(block >>> 6) & 63] : '='
    encoded += i + 2 < bytes.length ? alphabet[block & 63] : '='
  }
  return encoded
}
