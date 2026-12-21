const url =
  'https://gis.brevardfl.gov/gissrv/rest/services/Base_Map/Parcel_New_WKID2881/MapServer/5/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["PARCEL_ID='" + id + "'"],
})

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim())
  )
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
function required(value) {
  const v = text(value)
  if (
    !v ||
    /^(?:0+|N\/?A|NONE|NULL|UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NO (?:SITUS|ADDRESS)|NOT AVAILABLE|TBD|ADDRESS PENDING|REDACTED|EXEMPT|CONFIDENTIAL|[-*]+)$/i.test(
      v,
    )
  )
    throw Error('Missing or placeholder situs')
  return v
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  const row = data.features[0].attributes
  if (text(row.PARCEL_ID) !== id) throw Error('Wrong parcel')

  if (
    !/^\d{7}$/.test(text(row.TaxAcct)) ||
    row.TaxAcct !== row.PROPERTY_ID ||
    [row.Name, row.OWNER_PARCEL_ID].some((v) => text(v) && text(v) !== id) ||
    (row.OWNER_RENUMBER && row.OWNER_RENUMBER !== row.TaxAcct)
  )
    throw Error('Conflicting parcel identifiers')
  const number = required(row.STREET_NUMBER),
    street = required(row.STREET_NAME),
    city = required(row.CITY),
    zip = required(row.ZIP_CODE)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^3[234]\d{3}$/.test(zip) ||
    !/[a-z]/i.test(city) ||
    (text(row.STATE) && text(row.STATE) !== 'FL') ||
    (text(row.STREET_DIRECTION_PREFIX) &&
      !/^(?:[NS][EW]?|[EW])$/.test(text(row.STREET_DIRECTION_PREFIX))) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(street)
  )
    throw Error('Invalid situs')
  const unit = text(row.CONDO_NUMBER)
  if (row.CONDONUMBER && Number(unit) !== row.CONDONUMBER)
    throw Error('Missing or conflicting unit')
  if (unit) required(unit)
  return row
}

async function acquireParcel({ input, tools }) {
  if (!input || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id'))
    throw Error('Only parcel_id is accepted')
  const id = parcelId(input.parcel_id)
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (res.status !== 200) throw Error('Brevard HTTP ' + res.status)
  record(res.json(), id)
  await tools.capture.save('parcel', res)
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
