// Greene County PIN is the exact key published by Springfield GIS.
// Unprefixed address columns (including STATECODE) are owner data.
const fields = [
  'PIN',
  'DPIN',
  'PropAdr',
  'L_ADRNO',
  'L_ADRDIR',
  'L_ADRSTR',
  'L_ADRSUF',
  'L_CITYNAME',
  'L_ZIP1',
  'L_ZIP2',
  'LegalCombo',
  'SECTION',
  'TOWNSHIP',
  'RANGE',
  'SUBDIV',
  'CLASS',
  'LUC',
  'YRBLT',
  'SFLA',
  'ACRES',
  'SF',
  'DEPTH',
  'FRONACT',
  'SALEDT',
  'SALES_INST',
  'BOOK',
  'PAGE',
  'P_VALASM3',
  'P_VALAPR3',
  'TOTLAND',
  'TOTBLDG',
  'TOTASDLAND',
  'TOTASDBLDG',
]
const pin = (id) => typeof id === 'string' && /^88(?!0{10})\d{10}$/.test(id)
function request(id) {
  return {
    url: 'https://maps.springfieldmo.gov/arcgis/rest/services/Maps/GisViewer/MapServer/66/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`PIN='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.PIN === id &&
    a.DPIN ===
      [id.slice(2, 4), id.slice(4, 6), id.slice(6, 9), id.slice(9)].join('-') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !pin(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
  const result = await tools.http.request(request(id))
  if (result.status !== 200 || !exact(result.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE')
  await tools.capture.save('parcel', result)
}
