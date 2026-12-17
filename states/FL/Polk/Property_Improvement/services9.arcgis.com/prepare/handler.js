const service = 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
// Polk's parcel assessment in the Florida Statewide Cadastral feature service.
function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier
  if (Object.keys(row).length !== 1 || typeof id !== 'string' || !/^\d{18}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected only a direct 18-digit Polk parcel selector')
  return id
}


// The roll is annual. Enumerate a bounded page of assessment identifiers,
// without converting a year into a permit date or accepting caller-supplied rows.
export async function list({ from, to, params, tools }) {
  if (!from.endsWith('-01-01') || !to.endsWith('-12-31')) throw Error('Use full assessment years')
  const offset = params?.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0 || Object.keys(params || {}).some(k => k !== 'offset'))
    throw Error('Only a nonnegative page offset is supported')
  const first = Number(from.slice(0, 4)), last = Number(to.slice(0, 4))
  const response = await tools.http.request({
    method: 'GET', url: service,
    multiValueQueryString: {
      where: [`CO_NO=63 AND ASMNT_YR BETWEEN ${first} AND ${last} AND DOR_UC='001' AND NO_BULDNG=1 AND TOT_LVG_AR>0 AND ACT_YR_BLT>=1800`],
      outFields: ['CO_NO,PARCEL_ID,ASMNT_YR'], returnGeometry: ['false'], f: ['json'],
      orderByFields: ['OBJECTID'], resultOffset: [String(offset)], resultRecordCount: ['25'],
    },
  })
  if (response.status !== 200) throw Error('Cadastral list HTTP ' + response.status)
  const { features, exceededTransferLimit, error } = response.json()
  if (error || !Array.isArray(features)) throw Error('Cadastral list failed: ' + error?.message)
  const rows = features.map(({ attributes: r }) => {
    if (r.CO_NO !== 63 || !Number.isInteger(r.ASMNT_YR) || r.ASMNT_YR < first || r.ASMNT_YR > last)
      throw Error('Unexpected assessment')
    return { request_identifier: parcelId({ parcel_id: r.PARCEL_ID }) }
  })
  return { rows, truncated: !!exceededTransferLimit, next_offset: offset + rows.length }
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: service,
    multiValueQueryString: {
      where: ["CO_NO=63 AND PARCEL_ID='" + id + "'"],
      outFields: ['CO_NO,PARCEL_ID,PHY_ADDR1,PHY_ADDR2,PHY_CITY,PHY_ZIPCD,S_LEGAL,DOR_UC,ACT_YR_BLT,NO_BULDNG,TOT_LVG_AR,ASMNT_YR'],
      returnGeometry: ['false'], f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Cadastral service HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  const row = features?.[0]?.attributes
  if (exceededTransferLimit || features?.length !== 1 || +row.CO_NO !== 63 || row.PARCEL_ID !== id) {
    throw Error('Expected a single matching Polk parcel')
  }
  await tools.capture.save('parcel', response)
}
