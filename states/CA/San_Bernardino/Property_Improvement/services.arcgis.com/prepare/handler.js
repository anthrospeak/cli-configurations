function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{9}(?:0000)?$/.test(id)) {
    throw Error('Expected a nine-digit San Bernardino parcel number, optionally followed by 0000')
  }
  return id.slice(0, 9)
}

const permits =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Replacement_or_Repair_of_Onsite_Waste_Water_Treatment_Systems_Building_and_Safety_WFL1/FeatureServer/0/query'

// The historical layer mixes MM/DD/YYYY with YYYY/MM/DD and a few malformed strings.
function issueDate(value) {
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  const iso = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value)
  const date = us ? [us[3], us[1], us[2]] : iso?.slice(1)
  if (!date) return null
  const day = date.join('-')
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day) ? day : null
}

export async function list({ params, tools, from, to }) {
  if (params.rows || params.parcel_ids) {
    const rows = params.rows ?? params.parcel_ids.map((parcel_id) => ({ parcel_id }))
    rows.forEach(parcelId)
    return rows
  }
  const response = await tools.http.get(
    permits +
      '?where=1%3D1&outFields=Sheet1__APN,Sheet1__RECORD_ID,Sheet1__DATE_PERMIT_ISSUED&returnGeometry=false&f=json',
  )
  if (response.status !== 200) throw Error('OWTS list HTTP ' + response.status)
  const data = response.json()
  if (!data.features || data.exceededTransferLimit) throw Error('Incomplete OWTS permit list')
  const records = new Map()
  let missing = 0
  for (const { attributes: row } of data.features) {
    const issued = issueDate(row.Sheet1__DATE_PERMIT_ISSUED)
    const id = row.Sheet1__RECORD_ID
    if (!issued || !/^[A-Z0-9-]+$/.test(id) || !/^\d{9}0000$/.test(row.Sheet1__APN)) {
      missing++
      continue
    }
    if (issued < from || issued > to) continue
    const request_identifier = row.Sheet1__APN.slice(0, 9)
    records.set(request_identifier + ':' + id, { request_identifier, permit_number: id })
  }
  return {
    rows: [...records.values()],
    gaps: missing ? [missing + ' source rows lack a valid date or identifier'] : [],
  }
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const apn = id + '0000'
  const number = input.permit_number
  if (number != null && !/^[A-Z0-9-]+$/.test(number)) throw Error('Invalid permit number')
  const where = "Sheet1__APN='" + apn + "'" + (number ? " AND Sheet1__RECORD_ID='" + number + "'" : '')
  const result = await tools.http.get(
    permits +
      '?where=' +
      encodeURIComponent(where) +
      '&outFields=Sheet1__APN,Sheet1__RECORD_ID,Sheet1__DATE_PERMIT_ISSUED,Sheet1__DESCRIPTION&returnGeometry=false&f=json',
  )
  if (result.status !== 200) throw Error('OWTS permit lookup HTTP ' + result.status)
  const data = result.json()
  if (
    data.exceededTransferLimit ||
    !data.features?.length ||
    data.features.some(
      (f) => f.attributes.Sheet1__APN !== apn || (number && f.attributes.Sheet1__RECORD_ID !== number),
    )
  ) {
    throw Error('Expected matching septic replacement or repair permits')
  }
  await tools.capture.save('permits', result)
  const response = await tools.http.get(
    parcels +
      '?where=' +
      encodeURIComponent("APN='" + id + "'") +
      '&outFields=*&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('Parcel lookup HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.APN !== id) {
    throw Error('Expected one matching county parcel')
  }
  await tools.capture.save('parcel', response)
}
