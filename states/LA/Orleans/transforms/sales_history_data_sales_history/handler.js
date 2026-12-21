const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

const url = 'https://data.nola.gov/resource/hpm5-48nj.json'
function query(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{7}$/.test(id)) throw invalidSourceRecord;
  return { geopin: [id], $limit: ['1000'], $order: ['sale_date DESC,identifier,:id'] }
}
function select(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000)
    throw invalidSourceRecord;
  let site, point
  const dates = new Set()
  for (const a of rows) {
    const d = a.sale_date?.slice(0, 10)
    if (
      a.geopin !== id ||
      !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(a.sale_date) ||
      d < '1968-01-01' ||
      d > new Date().toISOString().slice(0, 10) ||
      new Date(d).toISOString().slice(0, 10) !== d ||
      dates.has(d)
    )
      throw invalidSourceRecord;
    dates.add(d)
    const g = a.geocoded_column,
      h = JSON.parse(g.human_address)
    const latitude = Number(g.latitude),
      longitude = Number(g.longitude)
    if (
      clean(h.address) !== clean(a.property_address) ||
      h.state !== 'LA' ||
      clean(h.city) !== 'NEW ORLEANS' ||
      !/^701\d\d$/.test(a.zip_code) ||
      a.zip_code !== h.zip ||
      !(latitude >= 29.85 && latitude <= 30.22 && longitude >= -90.15 && longitude <= -89.62)
    )
      throw invalidSourceRecord;
    const next = address(a.property_address, clean(h.city), h.zip)
    if (
      site &&
      (JSON.stringify(next) !== JSON.stringify(site) ||
        point.latitude !== latitude ||
        point.longitude !== longitude)
    )
      throw invalidSourceRecord;
    site = next
    point = { latitude, longitude }
  }
  return { site, point, id, dates: [...dates].sort().reverse() }
}
async function evidence({ input, readCapture, writeJson, writeRelationship }, field, title) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString,
    id = q?.[field]?.[0],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const record = select(JSON.parse(await readCapture('source')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: 'Orleans Parish ' + title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await emit('normalized_address', record.site)
  return { ...record, link, emit }
}

async function mapPreparedRecord(ctx) {
  const { point, id, dates, link, emit } = await evidence(ctx, 'geopin', 'NORA Sold Properties')
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await emit('location', { township: null, range: null, section: null, block: null, ...point })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('property_has_file', 'property', 'file')
  for (const [i, date] of dates.entries()) {
    const name = await emit(
      'sales_history',
      { ownership_transfer_date: date },
      'sales_history_' + i,
    )
    if (!i) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, 'file')
    }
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
