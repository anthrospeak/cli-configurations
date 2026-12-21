const endpoint =
  'https://maps.madisonal.gov/server/rest/services/Development_Dashboard_Base_MIL1/MapServer/1/query'
const parcelPattern = /^\d{2}-\d{2}-\d{2}-\d-\d{3}-\d{3}\.\d{3}(?:-CONDO)?$/
function query(id) {
  return {
    where: ["ParcelNum='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function transfer(data, id) {
  const row = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !row ||
    row.ParcelNum !== id ||
    !/^\d+$/.test(row.PIN) ||
    typeof row.PIN !== 'string'
  )
    throw Error('Expected one exact Madison County parcel')
  const { DeedType: type, DeedBook: book, DeedPage: page, DeedDate: date } = row
  if (
    !Number.isSafeInteger(date) ||
    date % 86400000 !== 0 ||
    date <= Date.UTC(1900, 0, 1) ||
    date === 0 ||
    !Number.isInteger(row.TaxYear) ||
    date >= Date.UTC(row.TaxYear + 1, 0, 1) ||
    !['DEED', 'WARR', 'SURV', 'QCD', 'SWD', 'QUIT'].includes(type) ||
    ![book, page].every(
      (x) =>
        typeof x === 'string' && /^[A-Z0-9-]+$/.test(x) && !/^(?:0+|NONE|NULL|NA|UNKNOWN)$/.test(x),
    )
  )
    throw Error('Missing or unsupported ownership deed')
  return row
}
async function acquireParcel({ input, tools, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !parcelPattern.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only a formatted Madison parcel_id string')
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('Madison County parcel HTTP ' + response.status)
  const row = transfer(response.json(), input.parcel_id)
  if (!/^[1-9]\d*[A-Z]? .+/.test(row.PropertyAddress))
    throw Error('Missing numbered property address')
  await tools.capture.save('parcel', response)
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
