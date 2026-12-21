function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:011-)?[1-9]\d{0,8}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only Clark parcel_id as text')
  return input.parcel_id.replace(/^011-/, '')
}
const upper = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const dirs = /^(N|E|S|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  RD: 'Rd',
  WAY: 'Way',
  CT: 'Ct',
  DR: 'Dr',
  PL: 'Pl',
  LN: 'Ln',
  LOOP: 'Loop',
  TER: 'Ter',
  PKWY: 'Pkwy',
  CIR: 'Cir',
  HWY: 'Hwy',
  TRL: 'Trl',
  PLZ: 'Plz',
  PATH: 'Path',
  SQ: 'Sq',
  ALY: 'Aly',
}
function address(line, city, zip, sub = '') {
  const raw = upper(line)
  const parts = /^([1-9]\d{0,5}[A-Z]?) (.+?) (\w+)(?: (?:UNIT |APT |STE |# ?)([A-Z\d-]+))?$/.exec(raw)
  if (!parts || !Object.hasOwn(suffixes, parts[3]))
    throw Error('Unrecognized Clark site street or number')
  const words = parts[2].split(' ')
  const dir = dirs.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const unit = upper(sub).replace(/^(?:UNIT |APT |STE |# ?)/, '')
  if (
    (parts[4] && unit && parts[4] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    [parts[4], unit].some((v) => v && /^(?:N\/A|NONE|UNKNOWN|NULL|TBD|0+)$/.test(v))
  )
    throw Error('Conflicting or placeholder unit')
  const town = upper(city),
    postal = upper(zip)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    words.some((w) => dirs.test(w)) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|UNASSIGNED|UNNAMED|UNIT|APT|STE|VACANT|MULTIPLE|NO ADDRESS|UNAVAILABLE)\b/.test(
      name + ' ' + town,
    ) ||
    (town && !/^[A-Z][A-Z '-]*$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Invalid property address')
  return {
    street_number: parts[1],
    street_pre_directional_text: dir,
    street_name: name,
    street_suffix_type: suffixes[parts[3]],
    street_post_directional_text: null,
    unit_identifier: parts[4] || unit || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Clark',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(-4) && postal.length > 5 ? postal.slice(-4) : null,
  }
}
// Clark County GIS, Taxlots for Public Use. Prop_id identifies the account, not a search by land stack.
const url =
  'https://services2.arcgis.com/ylxwjFBdCPBzP16d/arcgis/rest/services/TaxlotsforPublicUse/FeatureServer/0/query'
function query(id) {
  return {
    where: ['Prop_id = ' + id],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (String(a.Prop_id) !== id || a.AcctTypeDesc !== 'Real' || a.LandProp_id !== a.Prop_id)
    throw Error('Expected one real land account')
  const unit = upper(a.SitusBldgNum) + upper(a.SitusUnit)
  const line = [
    a.SitusHsNum,
    a.SitusHsSub,
    a.SitusStDir,
    a.SitusStName,
    a.SitusStType,
    unit ? 'UNIT ' + unit : '',
  ]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const city = upper(a.SitusCity),
    zip = upper(a.SitusZip1)
  if (
    line !== upper(a.SitusAddrs) ||
    upper(a.SitusAddrsFull) !== [line, city, zip].join(', ') ||
    upper(a.SitusCityStateZip) !== [city, 'WA', zip].join(' ') ||
    a.SitusHsSub?.trim()
  )
    throw Error('Conflicting Clark situs components')
  const site = address(line, city, zip, unit)
  if (
    site.street_name !== upper(a.SitusStName) ||
    site.street_pre_directional_text !== (upper(a.SitusStDir) || null)
  )
    throw Error('Ambiguous situs')
  return site
}
function record(data, id) {
  if (
    !/^[1-9]\d{0,8}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing or ambiguous parcel')
  const a = data.features[0].attributes
  const site = parcel(a, id)
  return { a, site }
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
  record(r.json(), id)
  await tools.capture.save('account', r)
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
