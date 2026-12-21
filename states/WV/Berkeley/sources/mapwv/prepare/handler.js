const valid = (id) =>
  typeof id === 'string' && /^02\d{2}[0-9A-Z]{4}\d{8}0000$/.test(id)
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PID')
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://mapwv.gov/Assessment/Detail/',
    multiValueQueryString: { PID: [id] },
  })
  if (
    response.status !== 200 ||
    !/^text\/html\b/i.test(response.headers['content-type'])
  )
    throw Error('INVALID_REPORT_RESPONSE')
  const $ = tools.cheerio.load(response.text())
  const label = (name) =>
    $('td')
      .filter((_, e) => $(e).text().trim() === name)
      .next('td')
      .map((_, e) => $(e).text().trim())
      .get()
  if (
    label('Root PID').join() !== id ||
    !label('County').includes('Berkeley') ||
    !label('Physical Address').length
  )
    throw Error('INVALID_BERKELEY_REPORT')
  await tools.capture.save('report', response)
}
