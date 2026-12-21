// Open Data KC terms https://data.kcmo.org/terms
// This site provides applications using data that has been modified for use from its original source, www.data.kcmo.gov, the official open data website of the City of Kansas City. The City of Kansas City makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.

const url = 'https://data.kcmo.org/resource/6g4y-sh3m.json'
const fields = 'apn,kivapin,address,addr,prefix,street,street_type,suite,fraction,legal,lot,block,platname,the_geom'
// Preserve the city's full county-prefixed APN, distinct from the municipal PIN.
const validId = id => typeof id === 'string' && /^CA(?!0+$)\d{18}$/.test(id)
function query(id) {
  return { apn: [id], $select: [fields], $limit: ['2'] }
}
function matches(rows, id) {
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.apn === id &&
    Object.keys(rows[0]).every(k => fields.split(',').includes(k))
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (Object.keys(params ?? {}).length || keys.length !== 1 ||
      !['parcel_id', 'request_identifier'].includes(keys[0]) || !validId(id))
    throw Error('Expected a single string parcel identifier')
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (res.status !== 200 || !matches(res.json(), id))
    throw Error('Missing, ambiguous or invalid parcel response')
  await tools.capture.save('source', res)
}
