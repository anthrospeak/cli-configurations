const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  const missing =
    /^(?:N\/?A|UNKNOWN|UNK|NONE|NULL|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|NO (?:ADDRESS|SITUS)|UNASSIGNED|UNNAMED|TBD|VACANT|[0 -]+)$/
  const unit = text(row.SitusUnit)
  const plus = text(row.SitusZip_4)
  if (
    !/^[1-9]\d*(?:[A-Z]|-\d+| 1\/2)?$/.test(number) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    missing.test(parts.join(' ')) ||
    /^(?:P\s*O BOX|POST OFFICE BOX|GENERAL DELIVERY)\b|#|\b(?:UNIT|APT|STE|SUITE)\b/.test(
      parts.join(' '),
    ) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    missing.test(city) ||
    !/^9\d{4}$/.test(zip) ||
    zip === '99999' ||
    (unit && (missing.test(unit) || !/[A-Z0-9]/.test(unit))) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

function propertyFor(id, use) {
  const value = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Assessor use labels SFR, 2plex/duplex and Condo-Res.
  if (['1100', '2200', '7300'].includes(use)) {
    value.property_usage_type = 'Residential'
    if (use === '2200') value.structure_form = 'Duplex'
    if (use === '7300') value.property_type = 'Unit'
  }
  return value
}

// The fixed-width key also encodes the book letter and the optional subparcel.
function sortKey(id) {
  const [, book, letter, page, parcel, sub = '0'] = /^(\d+)([A-Z]?)-(\d+)-(\d+)(?:-(\d+))?$/.exec(
    id,
  )
  return (
    book.padStart(3, '0') +
    (letter || ' ') +
    page.padStart(4, '0') +
    parcel.padStart(3, '0') +
    sub.padStart(2, '0')
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const first = request('parcel')
  const id = /^APN='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    first.multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    captures.length !== 1
  )
    throw invalidSourceRecord;
  async function features(name, url) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    const q = r.multiValueQueryString
    if (
      r.method !== 'GET' ||
      r.url !== url ||
      q.where.length !== 1 ||
      q.where[0] !== "APN='" + id + "'" ||
      q.outFields.length !== 1 ||
      q.outFields[0] !== '*' ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some(
        (x) => x.attributes?.APN?.trim() !== id || x.attributes.APN_SORT !== sortKey(id),
      )
    )
      throw invalidSourceRecord;
    await source(name)
    return d
  }

  const data = await features('parcel', parcels)
  if (data.features.length !== 1 || data.spatialReference?.wkid !== 4326)
    throw invalidSourceRecord;
  const feature = data.features[0]
  const row = feature.attributes
  if (
    row.PrintParcel !== id ||
    row.APN_SORT !== row.SortParcel ||
    [row.BOOK, row.PAGE, row.PARCEL, row.SUB_PARCEL].map(text).filter(Boolean).join('-') !== id
  )
    throw invalidSourceRecord;
  const site = address(row)
  if (
    text(row.SitusAddress) !==
    text(
      [row.SitusStreetNumber, row.SitusStreetName, row.SitusUnit, row.SitusCity, row.SitusZip].join(
        ' ',
      ),
    )
  )
    throw invalidSourceRecord;
  await emit('normalized_address', site, 'parcel')
  await emit('parcel', { parcel_identifier: row.APN }, 'parcel')
  await emit('property', propertyFor(row.APN, text(row.UseCode)), 'parcel')
  const center = feature.centroid
  if (
    !Number.isFinite(center?.x) ||
    !Number.isFinite(center?.y) ||
    !(center.x > -123 && center.x < -121 && center.y > 37 && center.y < 39)
  )
    throw Error('Expected Alameda geographic centroid')
  await emit(
    'location',
    {
      latitude: center.y,
      longitude: center.x,
      block: null,
      section: null,
      township: null,
      range: null,
    },
    'parcel',
  )
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')

  await link('property_has_parcel', 'property', 'parcel')
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || rings.length !== 1) throw invalidSourceRecord;
  const ring = rings[0]
  if (
    ring.length < 4 ||
    ring.some(
      ([x, y]) =>
        !(Number.isFinite(x) && Number.isFinite(y) && x > -123 && x < -121 && y > 37 && y < 39),
    ) ||
    ring[0][0] !== ring[ring.length - 1][0] ||
    ring[0][1] !== ring[ring.length - 1][1]
  )
    throw invalidSourceRecord;
  const polygon = ring.map(([longitude, latitude]) => ({ latitude, longitude }))
  await emit('geometry', { polygon }, 'parcel')
  await link('parcel_has_geometry', 'parcel', 'geometry')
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
