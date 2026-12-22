// Rockingham Planning Commission's Stratham tax map, updated through May 2020.
// The published assessor join must identify this exact PID, including all zeros.
const source = 'stratham'
const url =
  'https://services3.arcgis.com/gsGDFl1P9pL76TRG/arcgis/rest/services/Stratham_NH_Parcels_2020_With_Assessing/FeatureServer/0/query'
const fields =
  'PID,j_PID,J_status,MAP_1,LOT_1,SUB,TOWNNAME,Location,LOCNUMB,LOCNAME,ZONE,CARDS,YRBUILT,LNDTXVAL,BLDTXVAL,FEATXVAL,TOTTXVAL,SALEDATE,SALEBK,SALEPG'
const key = 'PID'
const valid = (id) => typeof id === 'string' && /^\d{18}$/.test(id)
function select(id) {
  return { where: ["PID='" + id + "'"], returnGeometry: ['false'] }
}
function identity(a, id) {
  return (
    a.j_PID === id &&
    a.J_status === 'Success' &&
    a.TOWNNAME === 'STRATHAM' &&
    [a.MAP_1, a.LOT_1, a.SUB].every((s) => typeof s === 'string' && /^\d{6}$/.test(s)) &&
    a.MAP_1 + a.LOT_1 + a.SUB === id
  )
}

function request(id) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id)
  )
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]))
    throw Error('INVALID_SELECTOR')
  const id = input[keys[0]]
  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_INPUT')
  const res = await tools.http.request(request(id))
  if (res.status !== 200 || !exact(res.json(), id)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save(source, res)
}
