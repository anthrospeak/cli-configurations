const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  cityZip = cityZip.replace(/\./g, '')
  const place = /^([A-Z][A-Z '-]*) IN (46[34]\d{2})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw Error('Missing Lake property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw Error('Missing unit number')
  if (unit.includes(' ') && !/^(?:APT|STE|UNIT|SUITE|#) [A-Z0-9-]+$/.test(unit)) throw Error('Ambiguous unit')
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|WITHHELD|TEMPORARY|VARIOUS|MULTIPLE|TEST|PLACEHOLDER|INVALID|PENDING|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Lake',
    country_code: 'US',
    route_number: null,
  }
}
// Lake County Surveyor's Office, Indiana. Noncommercial reuse with credit.
// https://www.arcgis.com/home/item.html?id=18b6b08c8c7e403cbd9451360c8f5a61
const layer =
  'https://services5.arcgis.com/8CXRnvSfSpwdf0R6/arcgis/rest/services/Lake_County_Parcels/FeatureServer/0/query'
function paramsFor(id) {
  if (typeof id !== 'string' || !/^45-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id))
    throw Error('Expected a formatted Lake state parcel ID')
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function verify(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw Error('Expected one complete parcel')
  const a = data.features[0].attributes
  if (
    a.PARCELID !== id ||
    a.Locstate !== 'IN' ||
    (clean(a.mtaxsetcode) && clean(a.mtaxsetcode) !== id.slice(-3))
  )
    throw Error('Conflicting Lake parcel')
  const upper = (s) => clean(s).toUpperCase()
  const line = upper(
    [a.LocstreetNumber, a.LocstreetDirection, a.LocstreetName, a.LocstreetSuffix].filter(Boolean).join(' '),
  )
  if (!a.LocstreetNumber || !a.LocstreetName || line !== upper(a.Situs_Add))
    throw Error('Inconsistent situs fields')
  const site = address(line, '', upper(a.Loccity) + ' IN ' + clean(a.LoczipCode))
  const legal = clean(a.mlegalDescription) || null
  const apt = /\b(?:APT|APARTMENT)[. ]+([A-Z0-9-]+)/.exec(upper(legal))
  if (apt && apt[1] !== site.unit_identifier) throw Error('Legal apartment conflicts with situs')
  const classes = {
    500: ['LandParcel', /^RES - VACANT PLATTED LOT$/],
    510: ['SingleFamily', /^ONE FAMILY DWELLING PLATTED$/],
    511: ['SingleFamily', /^RES-1-FAMILY 0 - 9\.99 ACRES$/],
    550: ['Condominium', /^CONDOMINIUM - PLATTED$/],
  }
  const code = clean(a.mpropertyclasscode)
  if (
    (code && !Object.hasOwn(classes, code)) ||
    (!code && clean(a.mpropertyclass)) ||
    (code && !classes[code][1].test(upper(a.mpropertyclass))) ||
    ((code === '550' || /\bCONDOMINI/.test(upper(legal))) && !site.unit_identifier)
  )
    throw Error('Unsupported or inconsistent class or missing unit')
  const type = code ? classes[code][0] : 'LandParcel'
  const rings = data.features[0].geometry?.rings
  if (
    (data.spatialReference?.latestWkid ?? data.spatialReference?.wkid) !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      (v) =>
        !Array.isArray(v) ||
        v.length !== 2 ||
        !v.every(Number.isFinite) ||
        v[0] < -87.57 ||
        v[0] > -87.18 ||
        v[1] < 41.14 ||
        v[1] > 41.78,
    ) ||
    new Set(rings[0].map((v) => v.join(','))).size < 3 ||
    rings[0][0].join(',') !== rings[0].at(-1).join(',')
  )
    throw Error('Expected a single closed Lake polygon')
  return { a, site, type, polygon: rings[0].map(([longitude, latitude]) => ({ latitude, longitude })) }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id')
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: paramsFor(input.parcel_id),
  })
  if (reply.status !== 200) throw Error('Parcel query failed ' + reply.status)
  verify(reply.json(), input.parcel_id)
  await tools.capture.save('parcel', reply)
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
