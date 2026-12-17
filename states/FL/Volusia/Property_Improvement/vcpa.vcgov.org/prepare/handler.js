// VCPA's public appraiser report includes the short parcel ID and alternate key.
const base = 'https://vcpa.vcgov.org'

function identifier(input) {
  const raw =
    input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier ?? input.altkey
  if (typeof raw !== 'string')
    throw Error('Expected a Volusia short parcel ID or alternate key as a string')
  const id = raw.trim().toUpperCase().replace(/-/g, '')
  if (!/^(?:\d{7}|\d{4}[A-Z0-9]{8})$/.test(id)) throw Error('Invalid Volusia identifier')
  return id
}

export async function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Supply params.rows or params.parcel_ids for a parcel-based run')
  for (const row of rows) identifier(row)
  return rows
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
    key = keys[0]
  }

  const report = await tools.http.get(base + '/parcel/export/?altkey=' + key + '&report=appraiser')
  if (report.status !== 200) throw Error('VCPA report HTTP ' + report.status)
  const $ = tools.cheerio.load(report.text())
  const value = (label) =>
    $('strong:contains("' + label + '")')
      .first()
      .parent()
      .next()
      .text()
      .trim()
  const parcel = value('Parcel ID:')
  if (
    value('Alternate Key:') !== key ||
    !/^\d{4}[A-Z0-9]{8}$/.test(parcel) ||
    (id !== key && id !== parcel)
  )
    throw Error('VCPA report identity mismatch')
  await tools.capture.save('appraiser', report)
}
