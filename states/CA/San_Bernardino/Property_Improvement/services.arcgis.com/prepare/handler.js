const permits =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Replacement_or_Repair_of_Onsite_Waste_Water_Treatment_Systems_Building_and_Safety_WFL1/FeatureServer/0/query'

// The historical layer mixes MM/DD/YYYY with YYYY/MM/DD and a few malformed strings.
function issueDate(value) {
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  const iso = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value)
  const date = us ? [us[3], us[1], us[2]] : iso?.slice(1)
  if (!date) return null
  const day = date.join('-')
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
    ? day
    : null
}

export async function list({ params, tools, from, to }) {
  if (Object.keys(params ?? {}).length) throw Error('Use issue dates only')
  const response = await tools.http.get(
    permits +
      '?where=1%3D1&outFields=OBJECTID,Sheet1__APN,Sheet1__RECORD_ID,Sheet1__DATE_PERMIT_ISSUED&returnGeometry=false&f=json',
  )
  if (response.status !== 200) throw Error('OWTS list HTTP ' + response.status)
  const data = response.json()
  if (!data.features || data.exceededTransferLimit) throw Error('Incomplete OWTS permit list')
  const records = new Map()
  let missing = 0
  for (const { attributes: row } of data.features) {
    const issued = issueDate(row.Sheet1__DATE_PERMIT_ISSUED)
    const id = row.Sheet1__RECORD_ID
    if (
      !issued ||
      !Number.isSafeInteger(row.OBJECTID) ||
      row.OBJECTID < 1 ||
      typeof id !== 'string' ||
      !/^[A-Z0-9-]+$/.test(id) ||
      !/^\d{9}0000$/.test(row.Sheet1__APN)
    ) {
      missing++
      continue
    }
    if (issued < from || issued > to) continue
    const request_identifier = String(row.OBJECTID)
    if (records.has(request_identifier)) throw Error('Ambiguous permit identifier')
    records.set(request_identifier, { request_identifier })
  }
  return {
    rows: [...records.values()],
    gaps: missing ? [missing + ' source rows lack a valid date or identifier'] : [],
  }
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function fetch({ input, params, tools }) {
  const objectId = input.request_identifier
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input).length !== 1 ||
    typeof objectId !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(objectId)
  )
    throw Error('Expected a permit identifier only')
  const where = 'OBJECTID=' + objectId
  const result = await tools.http.get(
    permits +
      '?where=' +
      encodeURIComponent(where) +
      '&outFields=OBJECTID,Sheet1__APN,Sheet1__RECORD_ID,Sheet1__DATE_PERMIT_ISSUED,Sheet1__DESCRIPTION&returnGeometry=false&f=json',
  )
  if (result.status !== 200) throw Error('OWTS permit lookup HTTP ' + result.status)
  const data = result.json()
  const row = data.features?.[0]?.attributes
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    row.OBJECTID !== Number(objectId) ||
    typeof row.Sheet1__RECORD_ID !== 'string' ||
    !/^[A-Z0-9-]+$/.test(row.Sheet1__RECORD_ID) ||
    !/^\d{9}0000$/.test(row.Sheet1__APN) ||
    !issueDate(row.Sheet1__DATE_PERMIT_ISSUED)
  )
    throw Error('Expected one matching issued permit')
  const id = row.Sheet1__APN.slice(0, 9)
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
