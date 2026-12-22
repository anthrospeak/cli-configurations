function exactRequest(req, base, query) {
  const actual = req?.multiValueQueryString
  return req?.method === 'GET' && req.url === base &&
    Object.keys(req).sort().join() === 'method,multiValueQueryString,url' &&
    Object.keys(actual || {}).length === Object.keys(query).length &&
    Object.keys(query).every(k => JSON.stringify(actual[k]) === JSON.stringify(query[k]))
}
const clean = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : ''

function original(req) {
  return req.url + '?' + Object.entries(req.multiValueQueryString).map(([k, [v]]) =>
    encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
}

// Two City of Providence fiscal rolls. FY2024 is ODC-By 1.0 (xvti-7dtw).
const rolls = {
  fy2024: ['xvti-7dtw', 'city,zip_postal'],
  fy2026: ['p9dd-mw2m', 'class_descrip,land_value,bldg_value'],
}
function projected(year, rows, req) {
  const [table, extra] = rolls[year]
  const fields = 'tax_map,unit,civic,street,suffix,formated_address,total_assmt,total_exempt,total_taxes,' + extra
  const r = rows?.[0], id = r?.tax_map
  if (!Array.isArray(rows) || rows.length !== 1 || typeof id !== 'string' ||
      !/^\d{3}-\d{4}-0000$/.test(id) || id === '000-0000-0000' || r.unit !== '0000' ||
      !exactRequest(req, 'https://data.providenceri.gov/resource/' + table + '.json',
        {$select: [fields], tax_map: [id], $limit: ['2']}) ||
      Object.keys(r).some(k => !fields.split(',').includes(k))) return null
  return r
}
function sameSite(left, right) {
  return left.tax_map === right.tax_map && clean(left.city) === 'PROVIDENCE' &&
    ['civic', 'street', 'suffix', 'formated_address'].every(k => clean(left[k]) && clean(left[k]) === clean(right[k])) &&
    clean(left.formated_address) === [left.civic, left.street, left.suffix].map(clean).join(' ')
}

// Direct jobs supply pairs. Join on the evidence, never the caller's archive key.
export async function assemble({inputs, params, emit, tools}) {
  if (Object.keys(params || {}).length) throw Error('UNEXPECTED_PARAMETERS')
  const pairs = new Map()
  for (const input of inputs) {
    const year = input.source_id, cap = input.captures[0]
    if (!Object.hasOwn(rolls, year) || input.captures.length !== 1 ||
        cap.name !== 'assessment' || cap.path !== 'captures/assessment.json' || cap.size > 65536)
      throw Error('INVALID_ROLL_CAPTURE')
    const row = projected(year, JSON.parse(await tools.readText(cap)), cap.request)
    if (!row || (input.source_url != null && input.source_url !== original(cap.request)) ||
        !exactRequest(input.source_http_request, cap.request.url, cap.request.multiValueQueryString) ||
        [input.request_identifier, input.parcel?.parcel_identifier].some(v => v != null && v !== row.tax_map))
      throw Error('PARCEL_EVIDENCE_CONFLICT')
    const pair = pairs.get(row.tax_map) || {}
    if (pair[year]) throw Error('DUPLICATE_ANNUAL_RECORD')
    pair[year] = {row, cap}
    pairs.set(row.tax_map, pair)
  }
  for (const [id, pair] of pairs) {
    if (!pair.fy2024 || !pair.fy2026 || !sameSite(pair.fy2024.row, pair.fy2026.row))
      throw Error('MISSING_OR_CONFLICTING_SITUS')
    await emit({record_key: id, parcel: {parcel_identifier: id},
      captures: Object.keys(rolls).map(name => ({name, from: pair[name].cap}))})
  }
}
