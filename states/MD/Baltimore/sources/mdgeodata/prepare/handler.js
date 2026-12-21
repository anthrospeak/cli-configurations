const url =
  'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_PropertyData/MapServer/0/query'
const valid = (id) => typeof id === 'string' && /^04\d{12}$/.test(id)
function query(id) {
  return {
    where: ["JURSCODE='BACO' AND ACCTID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one WGS84 Baltimore parcel')
  const feature = data.features[0],
    a = feature.attributes
  if (
    a?.ACCTID !== id ||
    a.JURSCODE !== 'BACO' ||
    (a.CT2020 && !a.CT2020.startsWith('24005')) ||
    (a.BG2020 && !a.BG2020.startsWith('24005'))
  )
    throw Error('Wrong parcel or jurisdiction')
  if (a.SDATWEBADR) {
    const codes = ['County', 'District', 'AccountNumber'].map(
      (name) => new RegExp('[?&]' + name + '=(\\d+)(?:&|$)').exec(a.SDATWEBADR)?.[1],
    )
    if (codes.some((v, i) => v?.length !== [2, 2, 10][i]) || codes.join('') !== id)
      throw Error('Conflicting SDAT reference')
  }
  return feature
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !valid(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a 14-digit Baltimore parcel_id string')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (reply.status !== 200) throw Error('MD iMAP HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
  await tools.capture.save('point', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
