// Franklin OperationalLayers. Both requests take the original PIN directly.
const root = 'https://franklincountymaps.net/arcgis/rest/services/OperationalLayers/MapServer/'
const layers = { parcel: 0, site: 1 }
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) =>
  typeof id === 'string' && /^(?!0000-00-0000|9999-99-9999)\d{4}-\d{2}-\d{4}$/.test(id)
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function extract(data, k, id) {
  const f = data.features?.[0]
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    f?.attributes?.PIN !== id ||
    !Number.isSafeInteger(f.attributes.OBJECTID) ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry
  )
    throw Error('Expected exactly one Franklin ' + k + ' matching this PIN')
  return f
}
function verify({ parcel, site }) {
  const p = parcel.attributes,
    s = site.attributes,
    city = clean(s.Post_Comm).toUpperCase()
  if (
    !/^(?!000000|999999)\d{6}$/.test(p.PARID) ||
    p.CUR !== 'Y' ||
    !clean(p.ALTID) ||
    clean(p.ALTID) !== clean(s.PID) ||
    s.State !== 'NC' ||
    !Number.isSafeInteger(s.Add_Number) ||
    clean(s.AddNum_Suf) ||
    !clean(s.L_FullName) ||
    clean(s.L_FullAddress) !== s.Add_Number + ' ' + clean(s.L_FullName) ||
    !/^27\d{3}$/.test(s.Post_Code) ||
    (s.LOT_NO && p.SUBLOT && clean(s.LOT_NO) !== clean(p.SUBLOT))
  )
    throw Error('Inconsistent or ambiguous Franklin map record')
  return { ...address(clean(s.L_FullAddress), city, 'NC', s.Post_Code, ''), county_name: 'Franklin' }
}
function address(line, city, state, postal, unit) {
  const bad =
    /\b(?:UNASSIGNED|TBD|NO NAME|UNKNOWN|UNNAMED|UNAVAILABLE|NONE|NA|NULL|MISSING|UNDEFINED|TEST|VARIOUS|MULTIPLE|VACANT|NOT ASSIGNED|ADDRESS|REDACTED|UNDETERMINED|NOT AVAILABLE|UNK|X+)\b/i
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 '.-]+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4})?)?$/.exec(postal)
  if (
    !m ||
    /^99999/.test(m[1]) ||
    bad.test(line + ' ' + city + ' ' + unit) ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?:[A-Z0-9]+(?:-[A-Z0-9]+)?)?$/.test(unit) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|PO BOX|P O BOX|AND|OR)\b/.test(m[2])
  )
    throw Error('Missing or ambiguous address')
  const tokens = m[2].split(' ')
  const dir = (x) => /^(N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'
      .split(' ')
      .find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    tokens.some(dir) ||
    tokens.some((x) => /^(?:RD|STREET|DR|LN|CT|AVE)$/.test(x))
  )
    throw Error('Ambiguous street')
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Supply only a Franklin parcel_id PIN')
  const records = {}
  for (const [key, number] of Object.entries(layers)) {
    const response = await tools.http.request({
      url: root + number + '/query',
      method: 'GET',
      multiValueQueryString: query(id),
    })
    if (response.status !== 200) throw Error('Franklin map HTTP ' + response.status)
    records[key] = extract(response.json(), key, id)
    await tools.capture.save(key, response)
  }
  verify(records)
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
