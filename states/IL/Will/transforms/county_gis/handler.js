const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|UNK|NO SITUS|UNAVAILABLE|WITHHELD|REDACTED|PENDING|PLACEHOLDER|MISSING|CONFIDENTIAL|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const site = address(line, unit, city + ' IL ' + zip)
  if (
    site.street_number !== a.HOUSENUMBE ||
    site.street_name !== a.STREETNAME ||
    site.street_pre_directional_text !== (a.PREFIXDIRE || null) ||
    site.street_post_directional_text !== (a.SUFFIXDIRE || null) ||
    site.unit_identifier !== (unit || null)
  )
    throw invalidSourceRecord;
  return { a, site, g }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures
  const req = c?.request,
    q = req?.multiValueQueryString
  const pin = /^PIN='(\d{16})'$/.exec(q?.where?.[0])?.[1]
  const expected = query(pin)
  if (
    rest.length ||
    c.name !== 'point' ||
    req.url !== url ||
    req.method !== 'GET' ||
    req.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw Error('Inconsistent GIS request')
  const { a, site, g } = point(JSON.parse(readCaptureBytes('point').toString()), pin)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.point,
  )
  async function put(type, value, edge = type) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
    if (type !== 'property') await link('property_has_' + edge, 'property', type)
  }
  const property = {
    parcel_identifier: pin,
    property_legal_description_text: null,
    property_type: 'LandParcel',
  }
  if (a.Property_Class === 'R') property.property_usage_type = 'Residential'
  await put('property', property)
  await put('parcel', { parcel_identifier: pin })
  await put('normalized_address', site, 'address')
  await put('location', {
    longitude: g.x,
    latitude: g.y,
    township: null,
    range: null,
    section: pin.slice(4, 6),
    block: pin.slice(6, 9),
    lot: pin.slice(9, 12),
  })
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await put('file', { original_url, name: 'Will County GIS Address Points ' + pin })
  if (/^\d+(?:\.\d+)?$/.test(a.Acres) && Number(a.Acres) > 0) {
    const acres = Number(a.Acres)
    await put('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
