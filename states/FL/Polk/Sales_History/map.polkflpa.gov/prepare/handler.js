// Official Polk Property Appraiser web map. Use its public ArcGIS proxy and map layers.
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

async function query(tools, layer, field, id, columns) {
  const url = 'https://map.polkflpa.gov/proxy.ashx?https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/' +
    layer + '/query?f=json&returnGeometry=false&outFields=' + columns +
    '&where=' + encodeURIComponent(field + " = '" + id + "'")
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Polk GIS returned HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || !features?.length || features.some(f => f.attributes[field] !== id)) {
    throw Error('Missing, truncated or mismatched Polk GIS result')
  }
  return response
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const parcel = await query(tools, 0, 'PARCELID', id, 'PARCELID,PROP_LOCATION,SHORT_DESC,DOR_USECD')
  if (parcel.json().features.length !== 1) throw Error('Ambiguous parcel')
  await tools.capture.save('parcel', parcel)
  const sales = await query(tools, 3, 'PARCEL_ID', id, 'PARCEL_ID,SALEDT,TRNS_DSCR,PRICE')
  await tools.capture.save('sales', sales)
}
