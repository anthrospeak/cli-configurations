// VCPA's public appraiser report includes the short parcel ID and alternate key.
const base = 'https://vcpa.vcgov.org'

function identifier(input) {
  const keys = Object.keys(input)
  if (
    keys.length !== 1 ||
    !['parcel_id', 'parcel', 'request_identifier', 'altkey'].includes(keys[0])
  )
    throw Error('Supply only one Volusia parcel selector')
  if (keys[0] === 'parcel' && Object.keys(input.parcel || {}).join() !== 'parcel_identifier')
    throw Error('Supply only parcel.parcel_identifier')
  const raw = input.parcel?.parcel_identifier ?? input[keys[0]]
  if (typeof raw !== 'string') throw Error('Expected a string identifier')
  const id = raw.trim().toUpperCase()
  if (/^\d{7}$/.test(id) && ['altkey', 'request_identifier'].includes(keys[0])) return id
  if (
    keys[0] === 'altkey' ||
    !/^\d{4}(?:[A-Z0-9]{8}|-[A-Z0-9]{2}-[A-Z0-9]{2}-[A-Z0-9]{4})$/.test(id)
  )
    throw Error('Invalid Volusia parcel identifier')
  return id.replace(/-/g, '')
}

export async function fetch({ input, tools }) {
  const id = identifier(input)
  let key = id
  if (id.length !== 7) {
    const search = await tools.http.request({
      method: 'POST',
      url: base + '/api/search/real-property',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'search%5Bvalue%5D=' + id + '&draw=1&length=10&start=0',
    })
    if (search.status !== 200) throw Error('VCPA lookup HTTP ' + search.status)
    const matches = search.json().data.filter((row) => row.parcel === id)
    const keys = [...new Set(matches.map((row) => row.altkey))]
    if (keys.length !== 1 || !/^\d{7}$/.test(keys[0])) throw Error('No unique VCPA parcel match')
    key = String(keys[0])
  }

  const report = await tools.http.get(base + '/parcel/export/?altkey=' + key + '&report=appraiser')
  if (report.status !== 200) throw Error('VCPA report HTTP ' + report.status)
  const $ = tools.cheerio.load(report.text())
  const value = (label) => {
    const matches = $('strong').filter((_, el) => $(el).text().trim() === label)
    if (matches.length !== 1) throw Error('Missing or ambiguous ' + label)
    return matches.parent().next().text().trim()
  }
  const parcel = value('Parcel ID:')
  if (
    value('Alternate Key:') !== key ||
    !/^\d{4}[A-Z0-9]{8}$/.test(parcel) ||
    (id !== key && id !== parcel)
  )
    throw Error('VCPA report identity mismatch')
  await tools.capture.save('appraiser', report)
}
