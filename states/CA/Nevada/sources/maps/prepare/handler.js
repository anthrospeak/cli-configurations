const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw Error('Ambiguous unit')
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw Error('Conflicting or invalid situs')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw Error('Missing or ambiguous street')
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^9[56]\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Nevada',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}
function query(id, layer) {
  if (typeof id !== 'string' || !/^(?!0{12}|9{12})\d{12}$/.test(id))
    throw Error('Expected Nevada 12-digit parcel_id')
  const q = {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
  if (layer === 'situs') Object.assign(q, { returnGeometry: ['true'], outSR: ['4326'] })
  return q
}
function row(d, id) {
  if (d.error || d.exceededTransferLimit || !Array.isArray(d.features) || d.features.length !== 1)
    throw Error('Expected one unambiguous Nevada APN record')
  const a = d.features[0].attributes
  if (a.APN !== id || !a.REPORT_URL?.endsWith('&APN=' + id))
    throw Error('Conflicting parcel reference')
  return a
}
function situs(a) {
  const short = a.APN.slice(0, 9)
  if (
    a.APN_FORMATTED !== short.match(/.../g).join('-') ||
    clean(a.SitusStreetName2) ||
    a.State !== 'CA'
  )
    throw Error('Ambiguous situs or parcel number')
  return address(street(a.ADDRESS), clean(a.PostOffice), clean(a.ZipCode))
}
function assessment(a) {
  const year = a.RollYear
  const amounts = [
    a.TotalLandValue,
    a.TotalImproveValue,
    a.BusinessPersonalPropVal,
    a.BusinessFixturesVal,
    a.GrossRollValue,
    a.ExemptionValue,
    a.NetRollValue,
  ]
  if (
    a.Status !== 'A' ||
    !/^20\d\d$/.test(year) ||
    amounts.some((v) => !Number.isSafeInteger(v) || v < 0) ||
    amounts.slice(0, 4).reduce((x, y) => x + y, 0) !== a.GrossRollValue ||
    a.GrossRollValue - a.ExemptionValue !== a.NetRollValue
  )
    throw Error('Missing or inconsistent active roll')
  return {
    tax_year: Number(year),
    property_land_amount: a.TotalLandValue,
    property_building_amount: a.TotalImproveValue,
    property_assessed_value_amount: a.GrossRollValue,
    property_exemption_amount: a.ExemptionValue,
    property_taxable_value_amount: a.NetRollValue,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
}
// Both published views in the same parcel service take the original APN.
const service =
  'https://maps.nevadacountyca.gov/arcgis/rest/services/web_public/parcel_address_sdevw/MapServer/'
const urls = { situs: service + '0/query', characteristics: service + '1/query' }
function check(data, id) {
  const s = row(data.situs, id),
    a = row(data.characteristics, id)
  const site = situs(s)
  if (
    s.APN7 !== id.slice(0, 9) ||
    a.APNSeven !== s.APN7 ||
    s.REPORT_URL !== a.REPORT_URL ||
    clean(s.HouseNumber) !== site.street_number ||
    clean(s.StreetName) !== site.street_name ||
    clean(s.PostTypeStreetAbbr) !== clean(site.street_suffix_type) ||
    clean(s.PreDirectionalStreet) !== clean(site.street_pre_directional_text) ||
    clean(s.PostDirectionalStreet) !== clean(site.street_post_directional_text) ||
    clean(s.PreTypeStreet) ||
    clean(s.FullStreetName) !==
      clean(
        [s.PreDirectionalStreet, s.StreetName, s.PostTypeStreet, s.PostDirectionalStreet]
          .filter(Boolean)
          .join(' '),
      ) ||
    clean(s.ADDRESS) !== clean(s.HouseNumber + ' ' + s.FullStreetName)
  )
    throw Error('Situs and parcel components disagree')
  if (
    data.situs.spatialReference?.wkid !== 4326 ||
    data.situs.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Expected geographic parcel polygon')
  const rings = data.situs.features[0].geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw Error('Missing parcel polygon')
  const polygon = rings.map((ring) => {
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw Error('Open boundary')
    return ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 38.98 ||
        latitude > 39.58 ||
        longitude < -121.31 ||
        longitude > -119.98
      )
        throw Error('Invalid boundary')
      return { longitude, latitude }
    })
  })
  return { a, site, tax: assessment(a), polygon }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id,
    data = {},
    replies = {}
  for (const [name, url] of Object.entries(urls)) {
    const res = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query(id, name),
    })
    if (res.status !== 200) throw Error('Nevada GIS HTTP ' + res.status)
    data[name] = res.json()
    row(data[name], id)
    replies[name] = res
  }
  check(data, id)
  for (const name of Object.keys(urls)) await tools.capture.save(name, replies[name])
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
