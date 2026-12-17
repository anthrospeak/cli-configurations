const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
const city = 'https://gismaps.oaklandca.gov/server/rest/services/Oakland_Parcels/MapServer/0/query'
const transfers = root + 'Assessor_Office_Ownership_Transfer_List/FeatureServer/1/query'
function roll(year) {
  return (
    root +
    'Assessor_Office_Secured_Tax_Roll_' +
    year +
    '_to_' +
    (year + 1) +
    '/FeatureServer/' +
    (year === 2026 ? 6 : year === 2021 ? 1 : 0) +
    '/query'
  )
}
export async function fetch({ input, tools }) {
  const id =
    input.parcel_id ??
    input.parcel?.parcel_identifier ??
    input.source_identifier ??
    input.request_identifier
  if (
    typeof id !== 'string' ||
    !/^\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Expected one Alameda print APN as text')
  async function query(name, url, key, extra = {}, fields = '*') {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + id + "'"],
        outFields: [fields],
        returnGeometry: [name === 'parcel' ? 'true' : 'false'],
        f: ['json'],
        ...extra,
      },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features) ||
      data.features.some((f) => f.attributes[key]?.trim() !== id)
    )
      throw Error('Incomplete or mismatched ' + name)
    if (name === 'parcel' && data.features.length !== 1) throw Error('Expected one county parcel')
    await tools.capture.save(name, response)
    return data.features[0]?.attributes
  }
  const row = await query('parcel', parcels, 'APN', { returnCentroid: ['true'], outSR: ['4326'] })

  if (row.SitusCity?.trim() === 'OAKLAND') {
    await query(
      'building',
      city,
      'PRINTPARCEL',
      {},
      'PRINTPARCEL,FORMAT_PARCEL,SORTPARCEL,SITUS_HOUSE_NUMBER_A,SITUS_STREET_NAME,SITUS_UNIT,SITUS_CITY,SITUS_ZIP_CODE_5,PC_NO_BUILDINGS,PC_NO_UNITS,PC_NO_STORIES,PC_BLDG_AREA,PC_BLDG_YEAR,PC_LOT_SIZE,USE_CODE,OWNER_NAME,MAILING_ADDRESS,MAILING_ADDRESS_UNIT,MAILING_ADDRESS_CITY_STATE,MAILING_ADDRESS_ZIP_5,MAILING_ADDRESS_ZIP_4,LAST_DOCUMENT_NUMBER,LAST_DOCUMENT_YEAR',
    )
  }
  await query('sales', transfers, 'apn')
  await query('roll2026', roll(2026), 'Print_Parcel')
}
