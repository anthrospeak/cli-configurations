const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const transfers = root + 'Assessor_Office_Ownership_Transfer_List/FeatureServer/1/query'

export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    typeof id !== 'string' ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !/^\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?$/.test(id)
  )
    throw Error('Expected only parcel_id with a string Alameda print APN')
  const url = transfers
  const name = 'sales'

  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["apn='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.some((f) => f.attributes?.apn?.trim() !== id)
  )
    throw Error('Incomplete or mismatched ' + name)
  if (!data.features.length) throw Error('No published transfers for APN')
  await tools.capture.save(name, response)
}
