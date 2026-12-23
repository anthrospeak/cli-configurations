// Same two Polk Property Appraiser map layers as the parcel lookup.
const base = 'https://map.polkflpa.gov/proxy.ashx?https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/'
const layers = [
  ['parcel', 0, 'OBJECTID', 'PARCELID', 'PROP_LOCATION,SHORT_DESC,DOR_USECD,VLS_FRMTXRLL,TOT_BLD_VAL,TOT_LND_VAL,TOTALVAL,ASSESSVAL,EX_VAL,TAXVAL'],
  ['sales', 3, 'rowid', 'PARCEL_ID', 'SALEDT,TRNS_DSCR,PRICE'],
]

export async function fetch({ tools, params }) {
  const { verification_ids: ids, ...extra } = params ?? {}
  if (Object.keys(extra).length || (ids !== undefined &&
      (!Array.isArray(ids) || !ids.length || ids.length > 60 || new Set(ids).size !== ids.length ||
       !ids.every(id => typeof id === 'string' && /^(?!0+$)\d{18}$/.test(id)))))
    throw Error('Expected up to 60 distinct Polk verification identifiers')

  for (const [name, layer, oid, key, fields] of layers) {
    const where = ids ? key + ' IN (' + ids.map(id => "'" + id + "'").join(',') + ')' : '1=1'
    const query = async (clause, options) => {
      const response = await tools.http.get(base + layer + '/query?f=json&where=' + encodeURIComponent(clause) + options)
      if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
      const data = response.json()
      if (data?.error) throw Error(name + ' ArcGIS error ' + data.error.code)
      return { response, data }
    }
    const count = await query(where, '&returnCountOnly=true')
    const expected = count.data.count
    if (!Number.isSafeInteger(expected) || expected < 0 || (!expected && (!ids || layer === 0)))
      throw Error('Invalid ' + name + ' count')
    await tools.capture.save(name + '-count', count.response)
    let last = -1, rows = 0, page = 0
    while (rows < expected) {
      const clause = page ? '(' + where + ') AND ' + oid + ' > ' + last : where
      const { response, data } = await query(clause, '&returnGeometry=false&outFields=' + [oid, key, fields].join(',') +
        '&orderByFields=' + oid + '%20ASC&resultRecordCount=5000')
      if (!Array.isArray(data.features) || !data.features.length || data.features.length > 5000)
        throw Error('Incomplete ' + name + ' page')
      for (const { attributes } of data.features) {
        const id = attributes?.[oid]
        if (!Number.isSafeInteger(id) || id <= last || (ids && !ids.includes(attributes[key])))
          throw Error('Unexpected or unordered ' + name + ' row')
        last = id
      }
      rows += data.features.length
      if (rows > expected || (rows === expected && data.exceededTransferLimit))
        throw Error('Changed ' + name + ' count')
      await tools.capture.save(name + '-' + String(++page).padStart(6, '0'), response)
    }
  }
}
