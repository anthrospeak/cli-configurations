// Beaufort County GIS, EnerGov "Parcels". City, State and ZIP apply to
// GisFile_MailingAdd. The parcel layer has no property city or postal code.
const endpoint =
  'https://gis.beaufortcountysc.gov/server/rest/services/EnerGov/MapServer/1/query'
const query = (id) => ({
  where: ["GisFile_PIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const pinPattern =
  /^[RMT]\d{3} [A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{4} [A-Z0-9]{4}$/
const clean = (x) =>
  typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
const upper = (x) => clean(x).toUpperCase()
function check(b, message) {
  if (!b) throw Error(message)
}
const placeholder =
  /\b(?:NONE|UNASSIGNED|TBD|TBA|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNKNOWN|MISSING|UNAVAILABLE|UNNAMED|UNDEFINED|REDACTED|INVALID|NULL|VACANT|UNINCORPORATED|VARIOUS|MULTIPLE|P O BOX|PO BOX|BOX|TEST|UNK|NA|DUMMY|TBD|PENDING)\b/
function address(p) {
  const line = upper(p.GisFile_SitusAddre)
  check(!placeholder.test(line), 'Missing situs')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  check(
    m && !/^9{5,}$/.test(m[1]) && !/^0+$/.test(m[3]),
    'Incomplete or ambiguous property address',
  )
  const words = m[2].split(' '),
    dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Ct Dr Rd Ln Way Trl Pkwy Nck Bnd Path Pl Blvd Sq Ter Cir Pt Hwy Aly Run Loop Walk Cv Trce Hbr Xing Ext Ridge Rdg Lndg Grv'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null,
    name = words.join(' ')
  check(
    suffix &&
      /^[A-Z][A-Z '-]*$/.test(name) &&
      !/\b(AND|OR|UNIT|LOT|APT|SUITE|STE|BLDG|BUILDING|SPACE|BOX|CT|LN|RD|ST|DR|NCK)\b/.test(
        name,
      ),
    'Unsupported street',
  )
  const legal = upper(p.GisFile_LegalDescr)
  const unit = /^UNIT ([A-Z0-9-]+) /.exec(legal)?.[1]
  if (unit && m[3]) check(unit === m[3], 'Unit conflict')
  if (!m[3] && /CONDOMINIUM|CONDO\b/.test(upper(p.GisFile_ClassCode)))
    check(
      unit && !/^0+$/.test(unit) && !/^UNIT \S+ (?:AND|&|THRU|TO) /.test(legal),
      'Ambiguous condominium unit',
    )
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier:
      m[3] ||
      (/CONDOMINIUM|CONDO\b/.test(upper(p.GisFile_ClassCode)) ? unit : null),
    city_name: null,
    state_code: 'SC',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: 'Beaufort',
    country_code: 'US',
  }
}
function parcel(d, id) {
  const feature = d.features?.[0],
    p = feature?.attributes,
    rings = feature?.geometry?.rings
  check(
    typeof id === 'string' &&
      pinPattern.test(id) &&
      !d.error &&
      !d.exceededTransferLimit &&
      d.features?.length === 1 &&
      p?.GisFile_PIN === id &&
      p.ParcelPIN === id &&
      p.GisFile_Status === 'A' &&
      d.spatialReference?.wkid === 4326 &&
      d.geometryType === 'esriGeometryPolygon' &&
      rings?.length,
    'Missing, inactive or conflicting parcel',
  )
  for (const ring of rings) {
    check(
      ring.length >= 4 &&
        ring.every(
          ([x, y]) =>
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            x > -81.1 &&
            x < -80.2 &&
            y > 31.9 &&
            y < 32.9,
        ) &&
        JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)),
      'Invalid Beaufort parcel polygon',
    )
  }
  const site = address(p)
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(p.GisFile_SaleDate))
  const day = m
    ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    : null
  if (day)
    check(
      day > '1900-01-01' &&
        Date.parse(day) <= Date.now() &&
        new Date(day).toISOString().slice(0, 10) === day,
      'Invalid sale date',
    )

  return { site, p, day, rings }
}
async function acquireParcel({ input, params, tools, ...other }) {
  const pin = input?.parcel_id
  check(
    typeof pin === 'string' &&
      pinPattern.test(pin) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length &&
      !Object.keys(other).length,
    'Expected only a Beaufort parcel_id string',
  )
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(pin),
  })
  check(response.status === 200, 'Parcel HTTP ' + response.status)
  parcel(response.json(), pin)
  await tools.capture.save('parcel', response)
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
