// The same public county parcel layer as the direct source. Standard, geometry-free
// queries allow 10,000 rows at once and still return each WGS84 centroid.
const layer =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0'

export async function fetch({ params, tools }) {
  const { verification_ids: ids, ...rest } = params ?? {}
  if (Object.keys(rest).length) throw Error('Unknown parameters')
  if (ids !== undefined && (
    !Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
    !ids.every(id => typeof id === 'string' && /^\d{9}$/.test(id))
  )) throw Error('Expected 1 to 100 distinct nine-digit APNs')
  const base = ids ? `APN IN ('${ids.join("','")}')` : '1=1'
  async function get(url, query = {}) {
    const response = await tools.http.request({
      method: 'GET', url, multiValueQueryString: { ...query, f: ['json'] },
    })
    if (response.status !== 200) throw Error('Parcel layer HTTP ' + response.status)
    const data = response.json()
    if (!data || data.error) throw Error('Parcel layer error')
    return { response, data }
  }
  const revision = async () => {
    const { data } = await get(layer)
    if (!Number.isSafeInteger(data.editingInfo?.lastEditDate))
      throw Error('Missing parcel layer revision')
    return data.editingInfo.lastEditDate
  }
  const version = await revision()
  const { response, data: { count } } = await get(layer + '/query', {
    where: [base], returnCountOnly: ['true'],
  })
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Missing or empty parcel count')
  await tools.capture.save('count', response)
  let last = 0, rows = 0
  for (let page = 1; rows < count; page++) {
    if (page > 2000) throw Error('Too many parcel pages')
    const where = !last ? base : (ids ? '(' + base + ') AND ' : '') + 'OBJECTID > ' + last
    const { response, data } = await get(layer + '/query', {
      where: [where], outFields: ['*'], orderByFields: ['OBJECTID ASC'],
      resultType: ['standard'], resultRecordCount: ['10000'],
      returnGeometry: ['false'], returnCentroid: ['true'], outSR: ['4326'],
    })
    if (!Array.isArray(data.features) || !data.features.length)
      throw Error('Truncated parcel export')
    for (const feature of data.features) {
      const oid = feature?.attributes?.OBJECTID
      if (!Number.isSafeInteger(oid) || oid <= last) throw Error('Missing or unordered OBJECTID')
      last = oid
    }
    rows += data.features.length
    if (rows > count || (rows === count && data.exceededTransferLimit === true))
      throw Error('Parcel count disagrees with the export')
    await tools.capture.save('page-' + String(page).padStart(6, '0'), response)
  }
  if (version !== await revision()) throw Error('Parcel layer changed during the export')
}
