const base = 'https://services2.arcgis.com/IxVN2oUE9EYLSnPE/arcgis/rest/services/'
function parcelId(row) {
  const ids = [
    row.parcel_id,
    row.parcel?.parcel_identifier,
    row.source_identifier,
    row.request_identifier,
  ].filter((v) => v != null)
  const keys = ids.map((v) => {
    if (typeof v !== 'string' || !/^\d{2}[- ]?\d{3}[- ]?\d{2}[- ]?\d{3}$/.test(v.trim()))
      throw Error('Expected a DeKalb parcel string')
    return v
      .trim()
      .replace(/[- ]/g, '')
      .replace(/^(..)(...)(..)(...)$/, '$1 $2 $3 $4')
  })
  if (new Set(keys).size !== 1) throw Error('Missing or conflicting parcel identifiers')
  return keys[0]
}
export async function fetch({ input, tools }) {
  const id = parcelId(input)
  async function save(name, service, layer, key, fields = '*', optional = false) {
    const response = await tools.http.request({
      url: base + service + '/FeatureServer/' + layer + '/query',
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + id + "'"],
        outFields: [fields],
        returnGeometry: ['false'],
        f: ['json'],
      },
    })
    if (response.status !== 200) throw Error('DeKalb GIS HTTP ' + response.status)
    const data = response.json()
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features) ||
      (!optional && !data.features.length) ||
      data.features.some((f) => f.attributes[key] !== id)
    )
      throw Error('Incomplete or mismatched ' + name)
    await tools.capture.save(name, response)
    return data.features.map((f) => f.attributes)
  }
  const [a, ...extra] = await save('situs', 'TaxParcelsOD', 0, 'PARCELID', '*')
  if (!a.SITEADDRESS || extra.length) throw Error('No unique DeKalb situs')
  for (let year = 2021; year <= 2025; year++)
    await save('roll' + year, 'Tax_Parcels_' + year, 2025 - year, 'ParcelID', '*', true)
  await save('sales', 'TYLER_SALES', 3, 'PARID', '*', true)
  // Exclude free-text comments and contact details. Some records include site access instructions.
  await save(
    'permits',
    'Building_Permits_2017_2020',
    0,
    'Parcel_ID',
    'APNO,PARENT_NO,Site_Property,Ap_Type,Work_Type,Work_Type_Descrip,Property_Type,Issue_Date,COO_Date,Structure_Type,Application_Milestone,Sq_ft,Parcel_ID,Contr_Name,Address,Year',
    true,
  )
}
