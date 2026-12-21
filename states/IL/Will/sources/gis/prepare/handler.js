const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw Error('Missing Will property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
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
    !/^(?:[1-9]\d*[A-Z]?|\d{1,2}[NSEW]\d{3})$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX)\b/.test(name)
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
    state_code: 'IL',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Will',
    country_code: 'US',
    route_number: null,
  }
}

// Will County GIS, Address Points. Verify the point's complete USPS line against
// all component fields, including secondary address information.
const url =
  'https://gis.willcountyillinois.com/hosting/rest/services/Basemap/Address_Points_V/MapServer/0/query'
function query(pin) {
  if (typeof pin !== 'string' || !/^\d{16}$/.test(pin) || /^0+$/.test(pin))
    throw Error('Expected the full 16-digit Will County PIN')
  return { where: ["PIN='" + pin + "'"], outFields: ['*'], outSR: ['4326'], f: ['json'] }
}
function point(data, pin) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.geometryType !== 'esriGeometryPoint' ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one address point in WGS84')
  const { attributes: a, geometry: g } = data.features[0]
  if (
    a.PIN !== pin ||
    clean(a.PIN_RECORDER).replaceAll('-', '') !== pin ||
    a.COUNTY !== 'WILL COUNTY' ||
    a.ACT_INACT !== 'TRUE' ||
    clean(a.PART_OF) ||
    !['ADDR_OTHER', 'PREFIXDIRE', 'SUFFIXDIRE', 'PART_OF'].every((k) => Object.hasOwn(a, k)) ||
    !Number.isFinite(g?.x) ||
    !Number.isFinite(g?.y) ||
    g.x < -88.31 ||
    g.x > -87.51 ||
    g.y < 41.18 ||
    g.y > 41.75
  )
    throw Error('Conflicting PIN, county, status or address point')
  const city = clean(a.CITY),
    zip = clean(a.ZIP_CODE)
  const line = [a.HOUSENUMBE, a.PREFIXDIRE, a.STREETNAME, a.SUFFIXTYPE, a.SUFFIXDIRE]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const unit = clean(a.ADDR_OTHER)
  const full = clean(a.USPS_ADDRE),
    tail = ' ' + city + ', IL ' + zip
  if (!full.endsWith(tail)) throw Error('Conflicting city, state or ZIP')
  const street = full.slice(0, -tail.length)
  if (
    unit
      ? !['UNIT ', 'APT ', 'STE ', 'SUITE ', '#'].some((x) => street === line + ' ' + x + unit)
      : street !== line
  )
    throw Error('Conflicting street or unit')
  const site = address(line, unit, city + ' IL ' + zip)
  if (
    site.street_number !== a.HOUSENUMBE ||
    site.street_name !== a.STREETNAME ||
    site.street_pre_directional_text !== (a.PREFIXDIRE || null) ||
    site.street_post_directional_text !== (a.SUFFIXDIRE || null) ||
    site.unit_identifier !== (unit || null)
  )
    throw Error('Ambiguous address components')
  return { a, site, g }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is supported')
  const res = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (res.status !== 200) throw Error('Will County GIS HTTP ' + res.status)
  point(res.json(), input.parcel_id)
  await tools.capture.save('point', res)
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
