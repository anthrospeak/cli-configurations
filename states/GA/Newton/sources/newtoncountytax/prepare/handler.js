// The commissioner publishes one complete, fully quoted CSV per snapshot.
const url = 'https://newtoncountytax.com/wp-content/uploads/2026/12/gadelinquentreal-12.1.26.csv'
const validId = (id) => typeof id === 'string' && /^[A-Z0-9]{16}$/.test(id) && !/^0+$/.test(id)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')

function fields(line) {
  const values = []
  const field = /"((?:[^"]|"")*)"(,|$)/y
  do {
    const match = field.exec(line)
    if (!match) throw Error('Malformed Newton CSV')
    values.push(clean(match[1].replace(/""/g, '"')))
    if (!match[2]) return values
  } while (field.lastIndex < line.length)
  throw Error('Truncated Newton CSV row')
}

function bills(text, id) {
  if (!validId(id)) throw Error('Invalid Newton ParcelNum')
  const lines = text.trimEnd().split(/\r?\n/)
  const keys = fields(lines[0])
  // Only the published 1 December snapshot is supported. Reject partial downloads.
  if (
    lines.length !== 5908 ||
    keys.length !== 142 ||
    new Set(keys).size !== keys.length ||
    keys[2] !== 'ParcelNum' ||
    ![
      'Location',
      'Year',
      'Bill #',
      'Taxes',
      'CountyName',
      'LegalDesc',
      'FMV',
      'LandValue',
      'BuildingValue',
      'PropertyType',
      'Acres',
      'PIN #',
    ].every((k) => keys.includes(k))
  )
    throw Error('Unexpected Newton tax roll layout')
  const result = []
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].includes(id)) continue
    const values = fields(lines[i])
    if (values.length !== keys.length) throw Error('Incomplete tax row')
    if (values[2] !== id) continue
    const r = Object.fromEntries(keys.map((k, j) => [k, values[j]]))
    if (
      !r.Printed.startsWith('12/1/2026 ') ||
      r.CountyName !== 'Newton' ||
      r.PropertyType !== 'REAL' ||
      !/^\d+$/.test(r['Bill #']) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(r.Location) ||
      (r['PIN #'] && r['PIN #'] !== id) ||
      !/^(19|20)\d\d$/.test(r.Year) ||
      +r.Year > 2026 ||
      result.some((v) => v.Year === r.Year || v.Location !== r.Location)
    )
      throw Error('Conflicting Newton parcel, address or tax year')
    result.push(r)
  }
  if (!result.length) throw Error('Parcel absent from December 2026 Newton delinquent real estate roll')
  return result.sort((a, b) => +b.Year - +a.Year)
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!validId(id) || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected only a 16-character Newton parcel_id string')
  const r = await tools.http.request({ url, headers: { 'User-Agent': 'Mozilla/5.0' } })
  if (r.status !== 200) throw Error('Newton tax roll HTTP ' + r.status)
  const rows = bills(r.text(), id)
  await tools.capture.save('roll-' + rows[0].ParcelNum.toLowerCase(), r)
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
