// All tables are part of the county assessor's current Realware parcel service.
const service = 'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/AsrTblsCy/FeatureServer/'
const tables = {"7": "assessment", "11": "situs", "8": "improvements"}
function rows(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Realware response')
  return data.features.map(({attributes: row}) => {
    if (!row || row.PARCELNO !== id || !/^R\d+$/.test(row.ACCOUNTNO) ||
        !/^20\d\d$/.test(row.BUILDDATEID) || (row.STATUSCODE && row.STATUSCODE !== 'A'))
      throw Error('Conflicting parcel or inactive record')
    return row
  })
}

export async function fetch({input, tools, params}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string') throw Error('Only parcel_id is accepted')
  const value = input.parcel_id.toUpperCase()
  if (!/^(?:\d{8}[A-Z]?|\d{3}-\d{2}-\d{3}[A-Z]?|13\d{11})$/.test(value))
    throw Error('Expected a Yavapai parcel number')
  const full = value.length === 13
  const split = full ? Number(value.slice(10,12)) : 0
  if (split > 26) throw Error('Unknown parcel split')
  const id = full ? value.slice(2,10) + (split ? String.fromCharCode(64+split) : '') : value.replace(/-/g,'')
  for (const [table,name] of Object.entries(tables)) {
    const response = await tools.http.request({
      url: service+table+'/query', method:'GET',
      multiValueQueryString: {
        where: ["PARCELNO='"+id+"'" + (table === '7' && full ? " AND CHECKDIGIT='"+value.slice(-1)+"'" : '')],
        f:['json'],outFields:['*'],returnGeometry:['false'],orderByFields:['OBJECTID ASC'],
      },
    })
    if (response.status !== 200) throw Error('Realware HTTP '+response.status)
    const found = rows(response.json(),id)
    if ((name !== 'improvements' && !found.length) || (['assessment','situs'].includes(name) && found.length !== 1))
      throw Error('Missing or ambiguous parcel '+name)
    await tools.capture.save(name,response)
  }
}
