const cardUrl = 'https://pbcpao.gov/Property/Details'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function pcn(v) {
  if (
    typeof v !== 'string' ||
    !/^(?:\d{8}[A-Z0-9]{9}|\d{2}-\d{2}-\d{2}-\d{2}-[A-Z0-9]{2}-[A-Z0-9]{3}-[A-Z0-9]{4})$/.test(v)
  )
    throw Error('Expected a Palm Beach PCN as text')
  return v.replace(/-/g, '')
}
function parseCard(html, id) {
  const records = [...html.matchAll(/\bvar model\s*=\s*(\{[^\r\n]+\})\s*;/g)]
  if (records.length !== 1) throw Error('Expected one public PAO assessment')
  const model = JSON.parse(records[0][1])
  const d = model.propertyDetail
  if (d?.PCN !== id || pcn(d.FormattedPCN) !== id || d.ConfidentialFlag !== 'N')
    throw Error('Mismatched or non-public assessment')
  // The page prints the card header separately from the serialized detail tables.
  function label(key) {
    const pattern = new RegExp('<span id="MainContent_lbl' + key + '">([^<]*)</span>', 'g')
    const header = html.slice(html.indexOf('<span id="MainContent_lblLocation"')).split('</table>')[0]
    const values = [...header.matchAll(pattern)]
    if (values.length !== 1) throw Error('Missing or duplicate card label ' + key)
    return clean(
      values[0][1]
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&nbsp;/g, ' '),
    )
  }
  if (pcn(label('PCN')) !== id) throw Error('Header PCN mismatch')
  for (const key of ['Location', 'LegalDesc', 'SaleDate', 'Book', 'Page'])
    if (clean(d[key]) !== label(key)) throw Error('Conflicting ' + key)
  if (
    !clean(d.LegalDesc) ||
    !/^0*[1-9]\d*[A-Z]? .+/.test(clean(d.Location)) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NO ADDRESS|UNASSIGNED|UNAVAILABLE|CONFIDENTIAL|VACANT|TBD|REDACTED|NONE|NULL|UNDETERMINED)\b/i.test(
      d.Location,
    )
  )
    throw Error('Missing property location or legal description')
  return model
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only parcel_id')
  const id = pcn(input.parcel_id)
  const card = await tools.http.request({
    url: cardUrl,
    method: 'GET',
    multiValueQueryString: { parcelId: [id] },
  })
  if (card.status !== 200) throw Error('PAO HTTP ' + card.status)
  parseCard(card.text(), id)
  await tools.capture.save('card', card)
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
