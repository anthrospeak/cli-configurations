const url =
  'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_PropertyData/MapServer/0/query'
// County, ward, section, five-character block (including its suffix space), lot.
function checkReference(link, id) {
  if (!link) return
  const parts = ['County', 'Ward', 'Section', 'Block', 'Lot'].map((key, i) => {
    const fields = link.split(/[?&]/).filter((v) => v.startsWith(key + '='))
    if (fields.length !== 1) throw Error('Missing or duplicate SDAT reference component')
    const value = decodeURIComponent(fields[0].slice(key.length + 1).replaceAll('+', ' '))
    if (value.length !== [2, 2, 2, 5, 3][i]) throw Error('Invalid SDAT reference width')
    return value
  })
  if (parts.join('') !== id) throw Error('Conflicting SDAT reference')
}
function checkBlock(id, section, block, lot) {
  const norm = (v) =>
    String(v ?? '')
      .trim()
      .replace(/^0+(?=.)/, '')
  if (
    norm(section) !== norm(id.slice(4, 6)) ||
    norm(block) !== norm(id.slice(6, 11)) ||
    norm(lot) !== norm(id.slice(11))
  )
    throw Error('Section, block or lot conflicts with account')
}
const valid = (id) => typeof id === 'string' && /^03\d{8}[ A-Z0-9][A-Z0-9]{3}$/.test(id)
function query(id) {
  return {
    where: ["JURSCODE='BACI' AND ACCTID='" + id + "'"],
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
    throw Error('Expected one WGS84 Baltimore City parcel')
  const feature = data.features[0],
    a = feature.attributes
  if (
    a?.ACCTID !== id ||
    a.JURSCODE !== 'BACI' ||
    (a.CT2020 && !a.CT2020.startsWith('24510')) ||
    (a.BG2020 && !a.BG2020.startsWith('24510'))
  )
    throw Error('Wrong parcel or jurisdiction')
  checkBlock(id, a.SECTION, a.BLOCK, a.LOT)
  checkReference(a.SDATWEBADR, id)
  return feature
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Baltimore City parcel_id string')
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
