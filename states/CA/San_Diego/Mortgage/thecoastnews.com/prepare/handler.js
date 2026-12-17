// Trustee notices are secondary evidence of past San Diego recordings.
// Each input pairs a Coast News legal notices issue slug with the original
// deed of trust instrument and the complete APN, including its suffix.
function record(input) {
  const id = input.instrument_number ?? input.request_identifier
  const apn = input.parcel_id
  if (
    !/^\d{4}-\d{7}$/.test(id) ||
    typeof apn !== 'string' ||
    !/^(?:\d{10}|\d{3}-\d{3}-\d{2}-\d{2})$/.test(apn) ||
    !/^legal-notices-[a-z]+-\d{1,2}-\d{4}$/.test(input.issue)
  )
    throw Error('Expected issue, parcel_id and YYYY-NNNNNNN instrument_number')
  return { request_identifier: id, parcel_id: apn.replace(/-/g, ''), issue: input.issue }
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Provide params.rows of recorded deed references')
  return params.rows.map(record)
}

export async function fetch({ input, tools }) {
  const { issue, parcel_id, request_identifier } = record(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://thecoastnews.com/wp-json/wp/v2/posts',
    multiValueQueryString: { slug: [issue], _fields: ['id,link,content.rendered'] },
  })
  if (response.status !== 200) throw Error('Notice publisher HTTP ' + response.status)
  const posts = response.json()
  if (
    posts.length !== 1 ||
    posts[0].link !== 'https://thecoastnews.com/' + issue + '/' ||
    !posts[0].content?.rendered?.includes(request_identifier)
  )
    throw Error('Expected a single public issue containing the requested recording')
  await tools.capture.save('notice-' + request_identifier, response)
  await captureParcel(tools, parcel_id)
}

async function captureParcel(tools, apn) {
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn='${apn}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes.apn !== apn
  ) {
    throw Error('Expected one matching SANDAG parcel')
  }
  await tools.capture.save('parcel', reply)
}
