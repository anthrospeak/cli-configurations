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

// Volusia open data item eb197c97eb314f218892c12c162f0a16, Parcel Ownership.
const layer =
  'https://maps5.vcgov.org/arcgis/rest/services/Open_Data/Open_Data_3/FeatureServer/34/query'

export async function fetch({ input, tools }) {
  const id = identifier(input)
  const field = id.length === 7 ? 'PARID' : 'ALT_ID'
  const response = await tools.http.request({
    method: 'GET',
    url: layer,
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Volusia GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Volusia GIS response')
  if (data.features.some((row) => row.attributes?.[field] !== id))
    throw Error('Volusia GIS parcel mismatch')
  await tools.capture.save('ownership', response)
}
