// Volusia County Parcel Ownership, ArcGIS item eb197c97eb314f218892c12c162f0a16.
const LAYER = {
  url: 'https://maps5.vcgov.org/arcgis/rest/services/Open_Data/Open_Data_3/FeatureServer/34/query',
  where: '1=1',
  objectId: 'OBJECTID',
  key: 'ALT_ID',
  keyFormat: /^(?!0+$)\d{4}[A-Z0-9]{8}$/,
  pageSize: 1000,
  outFields: '*',
  extra: { returnGeometry: ['true'], outSR: ['4326'] },
}
const MAX_PAGES = 2000

// Optional: params.verification_ids limits a supervised run to a few parcels.
function baseWhere(params) {
  const { verification_ids: ids, ...rest } = params ?? {}
  if (Object.keys(rest).length) throw Error('Unknown params: ' + Object.keys(rest).join(', '))
  if (ids === undefined) return LAYER.where
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 25 ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => typeof id === 'string' && LAYER.keyFormat.test(id))
  )
    throw Error('verification_ids must be 1 to 25 different parcel numbers')
  return `${LAYER.key} IN (${ids.map((id) => `'${id}'`).join(',')})`
}

export async function fetch({ params, tools }) {
  const base = baseWhere(params)
  async function query(label, multiValueQueryString) {
    const response = await tools.http.request({
      method: 'GET',
      url: LAYER.url,
      multiValueQueryString: { ...multiValueQueryString, f: ['json'] },
    })
    if (response.status !== 200) throw Error(`${label}: HTTP ${response.status}`)
    const data = response.json()
    if (data?.error) throw Error(`${label}: ArcGIS error ${data.error.code}`)
    return { response, data }
  }

  const expected = (await query('count', { where: [base], returnCountOnly: ['true'] })).data.count
  if (!Number.isSafeInteger(expected) || expected < 1) throw Error('The layer reports no rows')

  let last = null
  let rows = 0
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) throw Error(`More than ${MAX_PAGES} pages`)
    // Continue after the last object id rather than by offset, so a row can't be skipped or repeated.
    const after = `${LAYER.objectId} > ${last}`
    const { response, data } = await query('page ' + page, {
      where: [last === null ? base : base === '1=1' ? after : `(${base}) AND ${after}`],
      outFields: [LAYER.outFields],
      orderByFields: [LAYER.objectId + ' ASC'],
      resultRecordCount: [String(LAYER.pageSize)],
      ...LAYER.extra,
    })
    if (!Array.isArray(data.features)) throw Error(`page ${page}: no features`)
    if (!data.features.length) break
    for (const { attributes } of data.features) {
      const id = attributes?.[LAYER.objectId]
      if (!Number.isSafeInteger(id) || (last !== null && id <= last))
        throw Error(`page ${page}: object ids are missing or out of order`)
      last = id
    }
    rows += data.features.length
    await tools.capture.save('page-' + String(page).padStart(6, '0'), response)
    if (data.exceededTransferLimit !== true && rows >= expected) break
  }
  // A layer that changed while it was read is read again on the next attempt.
  if (rows !== expected) throw Error(`The layer reports ${expected} rows but returned ${rows}`)
}
