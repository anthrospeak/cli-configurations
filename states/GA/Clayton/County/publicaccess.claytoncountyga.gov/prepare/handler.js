// Clayton County encodes the district and land lot in the first five digits.
function pin(row) {
  const ids = [row.parcel_id, row.source_identifier, row.parcel?.parcel_identifier].filter(
    (v) => v != null,
  )
  if (
    !ids.length ||
    (typeof row.request_identifier === 'string' && /^\d{5}[A-Z]? /i.test(row.request_identifier))
  )
    ids.push(row.request_identifier)
  const seedQuery =
    typeof row.multiValueQueryString === 'string'
      ? JSON.parse(row.multiValueQueryString)
      : row.multiValueQueryString
  if (seedQuery?.where) {
    const where = seedQuery.where
    const fromSeed =
      Array.isArray(where) && where.length === 1 && /^parcelid\s*=\s*'([^']+)'$/i.exec(where[0])
    if (!fromSeed) throw Error('Ambiguous parcel seed')
    ids.push(fromSeed[1])
  }
  if (
    ids.some((v) => typeof v !== 'string' || !/^\d{5}[A-Z]? [A-Z0-9]{4,7}$/.test(v.trim().toUpperCase()))
  )
    throw Error('Expected a Clayton parcel identifier, including the internal space')
  const unique = [...new Set(ids.map((v) => v.trim().toUpperCase()))]
  if (unique.length !== 1) throw Error('Conflicting parcel IDs')
  return unique[0]
}

export async function fetch({ input, tools }) {
  const id = pin(input)
  const parcel = await tools.http.request({
    method: 'GET',
    url: 'https://services5.arcgis.com/m528W8U8YDYeMPrQ/arcgis/rest/services/Basemap/FeatureServer/15/query',
    multiValueQueryString: {
      where: ["parcelid='" + id + "'"],
      outFields: [
        'parcelid,siteaddres,streetno,streetname,sitecity,sitezip5,lot,landused,subdname,structype,saledate,saleprice,currentdee,currentd_1,deedyear',
      ],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (parcel.status !== 200) throw Error('GIS HTTP ' + parcel.status)
  const data = parcel.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes.parcelid !== id
  )
    throw Error('Missing or ambiguous Clayton parcel')
  await tools.capture.save('gis', parcel)

  for (const mode of [
    'residential',
    'land',
    'oby',
    'dek_profile',
    'value_history_main',
    'permits_summary',
  ]) {
    const page = await tools.http.request({
      method: 'GET',
      url: 'https://publicaccess.claytoncountyga.gov/Datalets/Datalet.aspx',
      multiValueQueryString: { mode: [mode], UseSearch: ['no'], pin: [id] },
    })
    if (page.status !== 200 || !page.body.toString().includes('PARID: ' + id + '<'))
      throw Error('Missing or conflicting Clayton ' + mode + ' card')
    await tools.capture.save(mode.replace(/_/g, '-'), page)
  }
}
