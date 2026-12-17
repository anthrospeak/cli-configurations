const metro = 'https://maps.nashville.gov/'

function parcelId(input) {
  const raw =
    input.parcel_id ?? input.parcel?.parcel_identifier ?? input.source_identifier ?? input.request_identifier
  if (typeof raw !== 'string') throw Error('Supply the Davidson parcel number as a string')
  const id = raw.toUpperCase().replace(/[ .-]/g, '')
  if (!/^\d{5}[A-Z0-9]{6,10}$/.test(id)) throw Error('Invalid Davidson parcel number')
  return id
}

async function query(tools, url, where, boundary = false) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: ['*'],
      returnGeometry: [String(boundary)],
      ...(boundary ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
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
  const { response, rows } = await query(tools, url, "STANPAR='" + id + "'", true)
  const p = rows[0]
  if (rows.length !== 1 || p.STANPAR !== id || p.APN !== id || !p.PropAddr || !Number.isInteger(p.ParID)) {
    throw Error('Expected one matching Davidson ownership parcel and PIN')
  }
  await tools.capture.save('parcel-' + id, response)
  const cards = await query(
    tools,
    'https://services2.arcgis.com/HdTo6HJqh92wn4D8/arcgis/rest/services/Parcels_with_Building_Characteristics_view/FeatureServer/0/query',
    "APN='" + id + "'",
  )
  if (cards.rows.some((c) => c.APN !== id || c.ParcelID !== p.ParID)) throw Error('Conflicting CAMA parcel')
  await tools.capture.save('buildings', cards.response)
  const owner = await tools.http.get(metro + 'parcelservice/ownerhistory/' + p.ParID)
  if (owner.status !== 200 || !owner.json()?.length) throw Error('No Metro owner history, HTTP ' + owner.status)
  await tools.capture.save('owner', owner)
  const assessment = await tools.http.get(metro + 'parcelservice/assessmenthistory/' + p.ParID)
  if (assessment.status !== 200 || !assessment.json()?.length)
    throw Error('No Metro assessment history, HTTP ' + assessment.status)
  await tools.capture.save('assessment', assessment)
}
