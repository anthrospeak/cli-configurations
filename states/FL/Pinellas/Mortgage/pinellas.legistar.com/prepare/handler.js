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
  return { response, rows }
}

// Each matter supplies a candidate parcel_id. The transform verifies the collateral
// against that parcel. Not every exhibit on an agenda contains a recorded loan.
// Pinellas STRAP order in the statewide cadastral file is range, township, section.
function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^(?:[A-Z0-9]{18}|\d{2} \d{2} \d{2} [A-Z0-9]{5} [A-Z0-9]{3} [A-Z0-9]{4})$/i.test(id.trim())) {
    throw Error('Expected a Pinellas STRAP or statewide parcel_id')
  }
  return id.trim().replace(/ /g, '').toUpperCase()
}


export async function list({ params, tools }) {
  if (!Array.isArray(params.matters) || !params.matters.length) throw Error('Supply params.matters')
  const rows = []
  for (const matter of params.matters) {
    const parcel_id = parcelId(matter)
    const result = await exhibits(tools, matter)
    for (const { path, ...row } of result.rows) rows.push({ ...row, parcel_id })
  }
  return rows
}

export async function fetch({ input, tools }) {
  const strap = parcelId(input)
  const { response, rows } = await exhibits(tools, input)
  const attachment = rows.find(row => row.request_identifier === input.request_identifier)
  if (!attachment) throw Error('No matching mortgage exhibit on this agenda')
  const pdf = await get(tools, attachment.path)
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected recorded mortgage PDF')
  await tools.capture.save('agenda', response)
  await tools.capture.save('mortgage', pdf)
  const detail = await tools.http.request({
    method: 'GET',
    url: 'https://www.pcpao.gov/property-details',
    multiValueQueryString: { s: [strap] },
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' }
  })
  if (detail.status !== 200) throw Error('Property Appraiser HTTP ' + detail.status)
  const actual = detail.text().match(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/i)?.[1]
  if (actual !== strap) throw Error('Mismatched or missing Pinellas parcel')
  await tools.capture.save('property-detail', detail)
}
