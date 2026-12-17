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
    if (!/\bmortgage\b/i.test(label) || /subordinat|release|satisfaction|assignment|draft|amendment/i.test(label)) return
    const path = $(a).attr('href')
    const match = /^View\.ashx\?M=F&ID=(\d+)&GUID=([a-f0-9-]+)(?:&G=[a-f0-9-]+)?$/i.exec(path)
    if (!match || !guid.test(match[2])) throw Error('Unexpected mortgage attachment link')
    rows.push({ matter_id, matter_guid, request_identifier: match[1], path })
  })
  return { response, rows }
}

// params.matters identifies the public agenda pages to inspect. The filing date is on the PDF.
export async function list({ params, tools }) {
  if (!Array.isArray(params.matters) || !params.matters.length) throw Error('Supply params.matters')
  const rows = []
  for (const matter of params.matters) {
    const result = await exhibits(tools, matter)
    for (const { path, ...row } of result.rows) rows.push(row)
  }
  return rows
}

export async function fetch({ input, tools }) {
  const { response, rows } = await exhibits(tools, input)
  const attachment = rows.find(row => row.request_identifier === input.request_identifier)
  if (!attachment) throw Error('No matching mortgage exhibit on this agenda')
  const pdf = await get(tools, attachment.path)
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected recorded mortgage PDF')
  await tools.capture.save('agenda', response)
  await tools.capture.save('mortgage', pdf)
}
