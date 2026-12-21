const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous property address')
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

function selector(input, params) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only the 14-digit Delaware parcel_id is accepted')
  return input.parcel_id
}

// 2026 triennial revaluation. Delaware County, Ohio Auditor's GIS Office.
const layer = 'https://services2.arcgis.com/ziXVKVy3BiopMCCU/arcgis/rest/services/ParcelsProposedValue/FeatureServer/0/query'
const query = id => ({where:["PARCEL_NO='" + id + "'"], outFields:['*'], returnGeometry:['false'],
  returnCentroid:['true'], outSR:['4326'], f:['json']})
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Delaware assessment parcel')
  const {attributes:a, centroid} = data.features[0]
  const id = a.PARCEL_NO
  if (!valid(id) || !/^\d{3}-\d{3}-\d{2}-\d{3}-\d{3}$/.test(a.ALT_PID) ||
      a.ALT_PID.replaceAll('-', '') !== id) throw Error('Conflicting parcel identifiers')
  // FullAddress has no separator between street and postal city. Require a
  // recognizable street ending, including explicit direction and unit.
  const m = /^(.+?), OH (43\d{3}(?:-\d{4})?)$/.exec(clean(a.FullAddress))
  if (!m) throw Error('Missing full site')
  const words = m[1].split(' ')
  const n = /^(?:NEW ALBANY|LEWIS CENTER|MAGNETIC SPRINGS|MOUNT GILEAD)$/.test(words.slice(-2).join(' ')) ? 2 : 1
  const city = words.splice(-n).join(' ')
  const address = site(words.join(' '), city, m[2])
  if (direction.test(city) || suffixes.some(s => s.toUpperCase() === city))
    throw Error('Missing postal city')
  if (centroid && (data.spatialReference?.wkid !== 4326 || !Number.isFinite(centroid.x) ||
      !Number.isFinite(centroid.y) || centroid.x >= -82.65 || centroid.x <= -83.35 ||
      centroid.y <= 40.05 || centroid.y >= 40.51)) throw Error('Invalid Delaware County centroid')
  return {a, address, id, centroid}
}

async function acquireParcel({input, params, tools}) {
  const id = selector(input, params)
  const response = await tools.http.request({method:'GET', url:layer, multiValueQueryString:query(id)})
  if (response.status !== 200) throw Error('Delaware parcel HTTP ' + response.status)
  if (parse(response.json()).id !== id) throw Error('Parcel differs from request')
  await tools.capture.save('source', response)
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
