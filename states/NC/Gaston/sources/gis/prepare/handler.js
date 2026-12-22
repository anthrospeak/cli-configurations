// Gaston County, NC: every parcel from the county's public ArcGIS layer, a page at a time.
// Only LAYER is specific to the county. The rest works for any ArcGIS layer that supports
// ordering and a numeric object id; copy this file with another LAYER to add a county.
const LAYER = {
  url: 'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query',
  where: '1=1',
  objectId: 'OBJECTID',
  key: 'PIN',
  keyFormat: /^\d{4}-\d{2}-\d{4}$/,
  pageSize: 5000,
  outFields:
    'OBJECTID,PIN,AKPAR,PID,WHOLE_ADDRESS,PHYSSTRADD,POSTAL,STATE,ZIP,YEARBLT,DESC1_DESC,property_use,LEGDESC_1,VacantImpro,Latitude,Longitude,XBEDRM,XBATHS,XHBATHS,SQFT,MULSTR,STRUCTTYPE,BASEMENT,parcel_year,FMV_IMPRV,FMV_LAND,FMV_TOTAL,TOTVAL,TAX_DISTRI,SALEDATE,SALE_YEAR,SALE_MTH,SALE_DAY,SALESAMT,DEED_BOOK,DEED_PAGE,DEEDTYPE,DEEDQUAL_CODEDESC,CURR_NAME1,CURR_NAME2,CURR_ADDR1,CURR_ADDR2,CURR_CITY,CURR_STATE,CURR_ZIPCODE,CALCAC,DEEDAC,PLAT_BOOK,PLAT_PAGE,Shape.STArea()',
  extra: { returnGeometry: ['true'], outSR: ['4326'] },
}
const MAX_PAGES = 2000

// Optional: params.verification_ids limits a supervised run to a few parcels.
function baseWhere(params) {
  const { verification_ids: ids, ...rest } = params ?? {}
  if (Object.keys(rest).length) throw Error('Unknown params: ' + Object.keys(rest).join(', '))
  if (ids === undefined) return LAYER.where
  if (!Array.isArray(ids) || !ids.length || ids.length > 25 || new Set(ids).size !== ids.length ||
      !ids.every((id) => typeof id === 'string' && LAYER.keyFormat.test(id)))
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
