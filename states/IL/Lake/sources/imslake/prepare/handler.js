const base = 'https://imslake.org/sd/lake/AssessorDB/'
const prefix = '#ctl00_contentPageContent_'
const valid = (id) =>
  typeof id === 'string' && /^(?:05|11|12|13|14|15)\d{8}$/.test(id)
function value($, key) {
  const field = $(prefix + key)
  if (field.length !== 1) throw Error('Missing or duplicate field ' + key)
  return field.text().trim().replace(/\s+/g, ' ')
}
function verify($, id) {
  if (
    !valid(id) ||
    value($, 'lblPropertyInformation') !== 'Location Information' ||
    value($, 'lblParcelNumberValue') !==
      id.replace(/(..)(..)(...)(...)/, '$1-$2-$3-$4') ||
    value($, 'lblAddress') !== 'Address:' ||
    value($, 'lblCity') !== 'City:' ||
    !$('title').text().includes('Lake County Township Assessors')
  )
    throw Error('Unexpected township parcel')
  for (const key of [
    'lnkCountyTaxBill',
    'lnkCountyExemptions',
    'lnkCountyMap',
  ]) {
    const link = $(prefix + key)
    if (link.length !== 1 || !link.attr('href')?.endsWith('&pin=' + id))
      throw Error('Conflicting township PIN')
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected one ten-digit PIN in a participating township')
  const url = base + 'Search.aspx'
  const search = await tools.http.get(url)
  if (search.status !== 200) throw Error('Parcel search HTTP ' + search.status)
  const $ = tools.cheerio.load(search.text()),
    data = {}
  for (const k of [
    '__VIEWSTATE',
    '__VIEWSTATEGENERATOR',
    '__EVENTVALIDATION',
  ]) {
    data[k] = $('#' + k).val()
    if (!data[k]) throw Error('Missing township search controls')
  }
  const name = 'ctl00$contentPageContent$'
  data[name + 'txtParcelNumber'] = id
  data[name + 'cmdSearch'] = $(prefix + 'cmdSearch').val()
  data[name + 'cboTownships'] = $(prefix + 'cboTownships option')
    .first()
    .val()
  for (const k of ['txtStreetNo', 'txtStreetDir', 'txtStreetName', 'txtCity'])
    data[name + k] = ''
  const result = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(data)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (
    result.status !== 302 ||
    new URL(result.headers.location, url).href.toLowerCase() !==
      (base + 'PropertyDetail.aspx').toLowerCase()
  )
    throw Error('Township search HTTP ' + result.status)
  // The public detail is selected by the preceding PIN search. Keep the form and cookies transient.
  const detail = await tools.http.get(base + 'PropertyDetail.aspx')
  if (
    detail.status !== 200 ||
    /sessionid|set-cookie|access_token|verificationtoken|client_secret|password|api[_-]?key/i.test(
      detail.text(),
    )
  )
    throw Error('Missing or session-bearing property response')
  verify(tools.cheerio.load(detail.text()), id)
  await tools.capture.save('parcel-' + id, detail)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
