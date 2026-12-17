// City Council subordination exhibits identify previously recorded deeds of trust.
// Supply a public exhibit URL, expected recording number and APN per row.
function record(input) {
  const id = input.instrument_number ?? input.request_identifier
  const apn = input.parcel_id?.replace(/-/g, '')
  if (
    !/^\d{4}-\d{7}$/.test(id) ||
    !/^\d{8}(?:\d{2})?$/.test(apn) ||
    !/^https:\/\/docs\.sandiego\.gov\/councildockets_attach\/[\w/-]+\.pdf$/i.test(input.url)
  ) {
    throw Error('Expected a City Council PDF url, parcel_id and YYYY-NNNNNNN instrument_number')
  }
  return { request_identifier: id, url: input.url, parcel_id: apn }
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Provide params.rows of public subordination exhibits')
  return params.rows.map(record)
}

export async function fetch({ input, tools }) {
  const { url, parcel_id, request_identifier } = record(input)
  const response = await tools.http.get(url)
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Expected a public City Council PDF, HTTP ' + response.status)
  }
  await tools.capture.save('exhibit-' + request_identifier, response)
  // An eight-digit APN must identify a unique parcel, including any suffix.
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn_8='${parcel_id.slice(0, 8)}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0].attributes.apn.startsWith(parcel_id)
  )
    throw Error('Unresolved or ambiguous parcel')
  await tools.capture.save('parcel', reply)
}
