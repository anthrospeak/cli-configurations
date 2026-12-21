const root = 'https://www.pamartinfl.gov/app/search/'
const pin = /^\d{2}-\d{2}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{5}-\d$/
const clean = v => String(v ?? '').trim().replace(/\s+/g,' ')
function parcel(data, id) {
  const row = data.records?.[0]
  if (!pin.test(id) || data.total !== 1 || data.records?.length !== 1 ||
      row.PIN !== id || row.PCNLink !== id.replace(/-/g,'') ||
      !Number.isSafeInteger(row.AIN) || row.AIN < 1) throw Error('Missing or conflicting Martin parcel')
  return row
}
function checkCard($, row) {
  const headers = $('.building-table tr').filter((_,tr) => $(tr).find('strong').first().text().trim() === 'PIN')
  if (!headers.length) throw Error('Property card header missing')
  headers.each((_,tr) => {
    const cells = $(tr).find('td').toArray().map(td=>clean($(td).clone().children('strong').remove().end().text()))
    if (cells[0] !== row.PIN || cells[1] !== String(row.AIN) || !cells[2] ||
        cells[2] !== clean(row.SitusAddress) || cells[2] !== clean(row.FullSitusAddress))
      throw Error('Conflicting property card identifiers or situs')
  })
  if ($('.parcel-map-frame').attr('data-pcn') !== row.PCNLink ||
      $('.parcel-map-frame').attr('data-ain') !== String(row.AIN))
    throw Error('Wrong map parcel')
}
async function acquireParcel({input,params,tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      typeof input.parcel_id !== 'string' || !pin.test(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id as a Martin PIN')
  const reply = await tools.http.request({url:root+'real-property',method:'GET',
    multiValueQueryString:{format:['json'],search:[input.parcel_id],searchField:['parcelId']}})
  if (reply.status !== 200) throw Error('Property search HTTP '+reply.status)
  const row = parcel(reply.json(),input.parcel_id)
  const card = await tools.http.get(root+'view/'+row.AIN)
  if (card.status !== 200) throw Error('Property card HTTP '+card.status)
  for (const r of [reply,card]) if (/password|sessionid|access_token|auth_token|csrf|client_secret|bearer |apikey|api_key|verificationtoken|set-cookie/i.test(r.text())) throw Error('Review new response before capture')
  checkCard(tools.cheerio.load(card.text()),row)
  await tools.capture.save('parcel',reply)
  await tools.capture.save('card',card)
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
