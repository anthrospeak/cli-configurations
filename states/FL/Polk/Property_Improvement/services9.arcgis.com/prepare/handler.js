// Polk's parcel assessment in the Florida Statewide Cadastral feature service.
function parcelId(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier
  if (typeof id !== 'string' || !/^\d{18}$/.test(id)) throw Error('Expected an 18-digit Polk parcel string')
  if (row.county && !/^Polk( County)?$/i.test(row.county)) throw Error('Wrong county')
  return id
}

export function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids')
  return rows.map(row => ({ ...row, request_identifier: parcelId(row) }))
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["CO_NO=63 AND PARCEL_ID='" + id + "'"],
      outFields: ['CO_NO,PARCEL_ID,PHY_ADDR1,PHY_CITY,PHY_ZIPCD,S_LEGAL,DOR_UC,ACT_YR_BLT,NO_BULDNG,TOT_LVG_AR,ASMNT_YR'],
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
