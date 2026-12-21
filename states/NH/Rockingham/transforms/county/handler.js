// NH Department of Revenue Administration via NH GRANIT. Planning use only.
// The state key includes both the county and municipal codes. Keep PID verbatim.
const source = 'mosaic'
const url = 'https://nhgeodata.unh.edu/nhgeodata/rest/services/CAD/ParcelMosaic/MapServer/1/query'
const fields = 'NH_GIS_ID,PID,CountyId,TownID,Town,StreetAddress,SLU'
const key = 'NH_GIS_ID'
const valid = (id) =>
  typeof id === 'string' && /^08\d{4}-[A-Za-z0-9][A-Za-z0-9 ._\/-]{0,90}$/.test(id)
function select(id) {
  return {
    where: ["CountyId='8' AND NH_GIS_ID='" + id + "'"],
    outSR: ['4326'],
    returnGeometry: ['true'],
  }
}
function identity(a, id) {
  return (
    a.CountyId === '8' &&
    typeof a.TownID === 'string' &&
    /^\d{4}$/.test(a.TownID) &&
    typeof a.PID === 'string' &&
    id === '08' + a.TownID + '-' + a.PID
  )
}

function request(id) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id)
  )
}

const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '')
const suffixes =
  'Ave Blvd Cir Ct Dr Ext Grv Hl Hwy Ln Loop Park Path Pkwy Pl Rd Rdg Run Sq St Ter Tpke Trl Way Xing Cres Cmn Cv Pt Walk Gln Hts Vw Lndg'.split(
    ' ',
  )
const aliases = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TURNPIKE: 'Tpke',
  TRAIL: 'Trl',
}
const placeholder =
  /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|NOT ASSIGNED|N A|NA|VACANT|MULTIPLE|VARIOUS|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|TEST|UNDEFINED|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
function address(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) return null
  const line = clean(raw)
  if (placeholder.test(line)) return null
  const marker = / (?:U-|# ?|(?:UNIT|SUITE|STE|APT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const unit = marker.exec(line)?.[1] ?? null
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^0+$/.test(unit)) return null
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const type = words.pop()
  const suffix = aliases[type] || suffixes.find((s) => s.toUpperCase() === type)
  const name = words.join(' ')
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|LOT|STE|SUITE|BLDG|BOX|PO|TRLR|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    return null
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Rockingham',
    state_code: 'NH',
    country_code: 'US',
  }
}
function matches(actual, expected, sourceUrl) {
  if (!actual || actual.method !== 'GET' || actual.url !== url || Object.keys(actual).length !== 3)
    return false
  const q = actual.multiValueQueryString,
    v = expected.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(v).length ||
    !Object.keys(v).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[k][0])
  )
    return false
  const encoded = Object.entries(q)
    .map(
      ([k, [value]]) =>
        k +
        '=' +
        encodeURIComponent(value)
          .replace(/[!~'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
          .replace(/%20/g, '+'),
    )
    .join('&')
  return sourceUrl === url + '?' + encoded
}
export async function handler(ctx) {
  const { input, block, reject, skip, retry, readCapture, writeJson, writeRelationship, map } = ctx
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const c = archive.captures[0]
  if (archive.captures.length !== 1 || c?.name !== source || c.type !== 'json')
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.[source]) return block('EMBED_CAPTURES_REQUIRED')
  const raw = await readCapture(source)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const a = data?.features?.[0]?.attributes,
    id = a?.[key]
  if (
    !exact(data, id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    !matches(c.request, request(id), archive.sourceUrl)
  )
    return reject('EVIDENCE_CONFLICT')
  const site = address(a[siteField])
  if (a[siteField] == null || a[siteField] === '') return skip('NO_SITUS')
  if (!site) return reject('AMBIGUOUS_SITUS')
  const result = verify(a, data, site)
  if (result.invalid) return reject('INVALID_RECORD')
  if (result.empty) return skip('NO_GROUP_EVIDENCE')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, value, trace = {}, name = type) {
    for (const [field, attr] of Object.entries(trace))
      if (value[field] != null)
        map(source, ['features', 0, 'attributes', attr], { entity: name, field })
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )
  const trace = {}
  for (const field of Object.keys(site))
    if (field.startsWith('street_') || field === 'unit_identifier') trace[field] = siteField
  if (site.municipality_name) trace.municipality_name = townField
  await entity('normalized_address', site, trace)
  await entity('file', { name: label + ' ' + id, original_url: archive.sourceUrl })
  await publish(result, entity, link, map)
}

const siteField = 'StreetAddress'
const label = 'NH DRA parcel via NH GRANIT (planning only)'
function verify(a, data, site) {
  const town = clean(a.Town)
  if (!/^[A-Z][A-Z '-]+$/.test(town) || placeholder.test(town)) return { invalid: true }
  site.municipality_name = town
  const property = {
    parcel_identifier: a.NH_GIS_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // DRA equalization codes 11 single family, 12 multi-family 2–4 units, 13 apartment building.
  if (['11', '12', '13'].includes(a.SLU)) property.property_usage_type = 'Residential'
  const polygons = boundaries(data)
  if (!polygons) return { invalid: true }
  const point = interior(polygons[0])
  if (!point) return { invalid: true }
  return {
    property,
    polygons,
    location: { ...point, block: null, township: null, section: null, range: null },
  }
}
async function publish({ property, polygons, location }, entity, link, map) {
  await entity('property', property, { parcel_identifier: key, property_usage_type: 'SLU' })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  for (const field of ['longitude', 'latitude'])
    map(source, ['features', 0, 'geometry', 'rings', 0], { entity: 'location', field })
  await link('property_has_location', 'property', await entity('location', location))
  await entity(
    'parcel',
    { parcel_identifier: property.parcel_identifier },
    { parcel_identifier: key },
  )
  await link('property_has_parcel', 'property', 'parcel')
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i
    map(source, ['features', 0, 'geometry', 'rings', i], { entity: name, field: 'polygon' })
    await entity('geometry', { polygon }, {}, name)
    await link('parcel_has_geometry', 'parcel', name)
  }
}
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null
  const polygons = []
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -71.6 ||
          p[0] > -70.5 ||
          p[1] < 42.6 ||
          p[1] > 43.35,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null
    let area = 0
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1])
    if (area <= 0) return null
    polygons.push(ring.map(([longitude, latitude]) => ({ longitude, latitude })))
  }
  return polygons
}
function interior(polygon) {
  let lo = Infinity,
    hi = -Infinity
  for (const p of polygon) {
    lo = Math.min(lo, p.latitude)
    hi = Math.max(hi, p.latitude)
  }
  const latitude = (lo + hi) / 2
  const xs = []
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i]
    if (a.latitude > latitude !== b.latitude > latitude)
      xs.push(
        a.longitude +
          ((b.longitude - a.longitude) * (latitude - a.latitude)) / (b.latitude - a.latitude),
      )
  }
  xs.sort((a, b) => a - b)
  if (!xs.length || xs.length % 2) return null
  let width = 0,
    longitude
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i]
      longitude = (xs[i] + xs[i + 1]) / 2
    }
  }
  return width > 0 ? { longitude, latitude } : null
}
const townField = 'Town'
