// Seed a published notice by URL, recording number and collateral APN.
export async function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply rows with parcel_id, notice_url and instrument_number')
  return params.rows
}

const metro = 'https://maps.nashville.gov/'

function parcelId(input) {
  const raw =
    input.parcel_id ?? input.parcel?.parcel_identifier ?? input.source_identifier ?? input.request_identifier
  if (typeof raw !== 'string') throw Error('Supply the Davidson parcel number as a string')
  const id = raw.toUpperCase().replace(/[ .-]/g, '')
  if (!/^\d{5}[A-Z0-9]{6,10}$/.test(id)) throw Error('Invalid Davidson parcel number')
  return id
}

async function query(tools, url, where) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { where: [where], outFields: ['*'], returnGeometry: ['false'], f: ['json'] },
  })
  if (response.status !== 200) throw Error('Metro GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Metro query')
  return { response, rows: data.features.map((f) => f.attributes) }
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const url = metro + 'arcgis/rest/services/Cadastral/Parcels/MapServer/0/query'
  const { response, rows } = await query(tools, url, "STANPAR='" + id + "'")
  const p = rows[0]
  if (rows.length !== 1 || p.STANPAR !== id || p.APN !== id || !p.PropAddr || !Number.isInteger(p.ParID)) {
    throw Error('Expected one matching Davidson ownership parcel and PIN')
  }
  await tools.capture.save('parcel-' + id, response)
  const notice = input.notice_url
  const instrument = String(input.instrument_number ?? input.request_identifier ?? '').replace(/^47037:/, '')
  if (
    !/^https:\/\/capitalcitypostings\.com\/hubfs\/(?:Capital%20City%20Posting\/)?CCP%20TN\/[a-zA-Z0-9_%.-]+\.pdf(?:\?hsLang=en)?$/.test(
      notice,
    ) ||
    !/^\d{8}-\d{7}$/.test(instrument)
  )
    throw Error('Invalid TN posting URL or Davidson recording number')
  const pdf = await tools.http.get(notice)
  if (pdf.status !== 200) throw Error('Notice HTTP ' + pdf.status)
  await tools.capture.save('notice-' + instrument, pdf)
}
