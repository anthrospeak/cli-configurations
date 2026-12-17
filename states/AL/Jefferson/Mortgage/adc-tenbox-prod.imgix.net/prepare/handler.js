async function parcel(input, tools) {
  const ids = [input.parcel_id, input.source_identifier, input.parcel?.parcel_identifier].filter(
    (x) => x != null,
  )
  const query =
    typeof input.multiValueQueryString === 'string'
      ? JSON.parse(input.multiValueQueryString)
      : input.multiValueQueryString
  if (query?.where) {
    const match =
      Array.isArray(query.where) &&
      query.where.length === 1 &&
      /^PARCELID\s*=\s*'(\d{16})'$/i.exec(query.where[0])
    if (!match) throw Error('Invalid BOE seed')
    ids.push(match[1])
  }
  if (!ids.length || /^\d{16}$/.test(input.request_identifier)) ids.push(input.request_identifier)
  if (ids.some((id) => typeof id !== 'string' || !/^\d{16}$/.test(id) || id !== ids[0]))
    throw Error('Expected one 16-digit Jefferson parcel ID as text')
  const id = ids[0]
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://jccgis.jccal.org/server/rest/services/BOE/JCParcelsWMS/MapServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: [
        'PARCELID,ParcelNo,ADDRAPT_PS,ADDR_APR,APARTMENT,Property_City,Property_State,ZIP,Legal_Desc,SUBDIV_NAME',
      ],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('BOE HTTP ' + reply.status)
  const data = reply.json(),
    row = data.features?.[0]?.attributes
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    row.PARCELID !== id ||
    row.ParcelNo.replace(/[ .]/g, '') !== id
  )
    throw Error('Missing or ambiguous Jefferson parcel')
  await tools.capture.save('gis', reply)
  return row.ParcelNo.trim()
}

export async function fetch({ input, tools }) {
  if (
    !/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/(?:[\dA-F]{32}|Notice%20of%20sale)\.v\d+\.pdf$/.test(
      input.notice_url,
    ) ||
    typeof input.instrument_number !== 'string' ||
    !/^\d{10}$/.test(input.instrument_number)
  )
    throw Error('Expected a published notice URL and original mortgage instrument number')
  await parcel(input, tools)
  const pdf = await tools.http.get(input.notice_url)
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing notice PDF')
  await tools.capture.save('notice-' + input.instrument_number, pdf)
}
