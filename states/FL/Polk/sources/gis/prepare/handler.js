// Official Polk Property Appraiser web map. Use its public ArcGIS proxy and map layers.
function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier
  if (Object.keys(row).length !== 1 || typeof id !== 'string' || !/^\d{18}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected only a direct 18-digit Polk parcel selector')
  return id
}

async function query(tools, layer, field, id, columns) {
  const url = 'https://map.polkflpa.gov/proxy.ashx?https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/' +
    layer + '/query?f=json&returnGeometry=false&outFields=' + columns +
    '&where=' + encodeURIComponent(field + " = '" + id + "'")
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Polk GIS returned HTTP ' + response.status)
  const { error, features, exceededTransferLimit } = response.json()
  // A complete empty sales response is evidence for the Sales History transform.
  if (error || exceededTransferLimit || !Array.isArray(features) || features.some(f => f?.attributes?.[field] !== id)) {
    throw Error('Invalid, truncated or mismatched Polk GIS result')
  }
  return response
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const parcel = await query(tools, 0, 'PARCELID', id, 'PARCELID,PROP_LOCATION,SHORT_DESC,DOR_USECD,VLS_FRMTXRLL,TOT_BLD_VAL,TOT_LND_VAL,TOTALVAL,ASSESSVAL,EX_VAL,TAXVAL')
  if (parcel.json().features.length !== 1) throw Error('Missing or ambiguous parcel')
  await tools.capture.save('parcel', parcel)
  const sales = await query(tools, 3, 'PARCEL_ID', id, 'PARCEL_ID,SALEDT,TRNS_DSCR,PRICE')
  await tools.capture.save('sales', sales)
}
