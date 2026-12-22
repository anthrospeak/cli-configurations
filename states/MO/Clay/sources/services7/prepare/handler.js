function parcel(input, params) {
  const pin = input?.parcel_id
  if (
    typeof pin !== 'string' ||
    !/^(?!000)\d{14}$/.test(pin) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Clay real estate parcel_id string')
  return pin
}
const url =
  'https://services7.arcgis.com/3c8lLdmDNevrTlaV/arcgis/rest/services/ClayCountyParcelService/FeatureServer/0/query'
function select(data, pin) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.parcel_id !== pin ||
    !a.situs_num ||
    !a.situs_st_name ||
    !a.situs_display ||
    !Number.isSafeInteger(a.prop_id) ||
    a.prop_id < 1
  )
    throw Error('Invalid or ambiguous Clay parcel')
  return a
}
async function acquireParcel({ input, params, tools }) {
  const pin = parcel(input, params)
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["parcel_id='" + pin + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Clay GIS HTTP ' + reply.status)
  select(reply.json(), pin)
  await tools.capture.save('parcel', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
