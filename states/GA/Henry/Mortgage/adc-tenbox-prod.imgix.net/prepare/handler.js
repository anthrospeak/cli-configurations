const parcels = 'https://arcgis.co.henry.ga.us/server/rest/services/Parcels/MapServer/12/query'

async function get(tools, url, query) {
  const response = await tools.http.request({ url, ...(query ? { multiValueQueryString: query } : {}) })
  if (response.status !== 200) throw Error('Henry County source HTTP ' + response.status)
  return response
}

async function pdf(tools, name, url) {
  const res = await get(tools, url)
  if (res.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected a PDF for ' + name)
  await tools.capture.save(name, res)
}

export async function fetch({ input, params, tools }) {
  const id = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier ?? input.source_identifier
  if (typeof id !== 'string' || !/^[A-Z0-9-]{12}$/.test(id) ||
      [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier].some(v => v != null && v !== id))
    throw Error('Expected one Henry County parcel ID as a string')
  const response = await get(tools, parcels, {
    f: ['json'], where: ["PARCEL_NO='" + id + "'"], returnGeometry: ['false'],
    outFields: ['PARCEL_NO,ST,HOUSE_NUMB,PRE_DIRECT,STREETNAME,POST_TYPE,POST_DIR,UNIT,FULLADDRES,POSTALCITY,ZIP,Venue,INCORPORAT,ACREAGE_1,ZONING,SUBDIVISIO,LANDLOT_1,LANDDISTRI'],
  })
  const data = response.json()
  const row = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || data.features?.length !== 1 || row?.PARCEL_NO !== id || !row.FULLADDRES)
    throw Error('No unique Henry County situs for parcel')
  await tools.capture.save('situs', response)
  const url = input.notice_url ?? params?.notice_url
  if (!/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/(?:[\w.-]|%20)+\.pdf$/.test(url))
    throw Error('Supply a public notice_url for one security deed')
  await pdf(tools, 'notice', url)
}
