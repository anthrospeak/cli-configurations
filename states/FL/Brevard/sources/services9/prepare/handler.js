const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["CO_NO=15 AND PARCEL_ID='" + id + "'"],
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

  if (row.CO_NO !== 15 || text(row.PARCELNO) !== id || !/^\d{7}$/.test(text(row.ALT_KEY)))
    throw Error('Conflicting roll identity')
  if (!Number.isInteger(row.ASMNT_YR) || row.ASMNT_YR < 1900) throw Error('Invalid roll year')
  situs(row)
  return row
}
function situs(row) {
  const zip = required(row.PHY_ZIPCD),
    city = required(row.PHY_CITY),
    line = required(row.PHY_ADDR1)
  const parts = line.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?(.+) ([A-Z]{2,9})(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/,
  )
  if (
    !parts ||
    !/^3[234]\d{3}$/.test(zip) ||
    !/[a-z]/i.test(city) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(parts[3])
  )
    throw Error('Ambiguous physical address')
  const line2 = text(row.PHY_ADDR2)
  const unit = line2 ? line2.match(/^(?:APT |UNIT |STE |# ?)([A-Z0-9-]+)$/)?.[1] : null
  if (line2 && (!unit || (parts[6] && parts[6] !== unit))) throw Error('Unresolved unit')
  return {
    number: parts[1],
    pre: parts[2] || null,
    name: required(parts[3]),
    type: parts[4],
    post: parts[5] || null,
    unit: unit || parts[6] ? required(unit || parts[6]) : null,
    city,
    zip,
  }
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
