// Source input keys are opaque. Join only on the ten-digit APN confirmed by
// the request and its single response record, never on source order or address.
function assessmentId(data, request) {
  const id = data?.[0]?.Parcel_number
  const numbers = request.multiValueQueryString?.parcelNumber
  if (
    request.url !== 'https://www.sdarcc.gov/bin/cosd/parcel-request' ||
    !Array.isArray(numbers) || numbers.length !== 1 || numbers[0] !== id ||
    !Array.isArray(data) || data.length !== 1
  )
    throw Error('Expected a single matching ARCC assessment')
  return id
}

function parcelId(data, request) {
  const record = data?.features?.[0]?.attributes
  const id = record?.apn
  const where = request.multiValueQueryString?.where
  if (
    request.url !== 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    !Array.isArray(where) || where.length !== 1 || where[0] !== "apn='" + id + "'" ||
    data?.error || data?.exceededTransferLimit ||
    !Array.isArray(data?.features) || data.features.length !== 1 ||
    typeof id !== 'string' || record.apn_8 !== id.slice(0, 8)
  )
    throw Error('Expected a single matching SANDAG parcel')
  return id
}

function index(inputs, name, identify, tools) {
  const records = new Map()
  for (const input of inputs) {
    const [capture] = input.captures
    if (input.captures.length !== 1 || capture.name !== name || capture.request?.method !== 'GET')
      throw Error('Unexpected San Diego source capture')
    const id = identify(JSON.parse(tools.readText(capture)), capture.request)
    if (
      typeof id !== 'string' || !/^(?!0{10})\d{10}$/.test(id) ||
      (input.request_identifier != null && input.request_identifier !== id) ||
      (input.parcel != null && input.parcel.parcel_identifier !== id)
    )
      throw Error('Inconsistent San Diego APN')
    if (records.has(id)) throw Error('Duplicate San Diego APN')
    records.set(id, capture)
  }
  return records
}

export async function assemble({ sources, tools, emit }) {
  const rolls = index(sources.arcc, 'assessment', assessmentId, tools)
  const parcels = index(sources.sandag, 'parcel', parcelId, tools)
  if (rolls.size !== parcels.size || [...rolls.keys()].some((id) => !parcels.has(id)))
    throw Error('Unmatched San Diego APNs')
  for (const [id, assessment] of rolls) {
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: [{ from: assessment, name: 'assessment' }, { from: parcels.get(id), name: 'parcel' }],
    })
  }
}
