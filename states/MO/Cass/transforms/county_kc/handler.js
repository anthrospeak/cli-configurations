// Open Data KC terms https://data.kcmo.org/terms
// This site provides applications using data that has been modified for use from its original source, www.data.kcmo.gov, the official open data website of the City of Kansas City. The City of Kansas City makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.

const url = 'https://data.kcmo.org/resource/6g4y-sh3m.json'
const fields = 'apn,kivapin,address,addr,prefix,street,street_type,suite,fraction,legal,lot,block,platname,the_geom'
// Preserve the city's full county-prefixed APN, distinct from the municipal PIN.
const validId = id => typeof id === 'string' && /^CA(?!0+$)\d{18}$/.test(id)
function query(id) {
  return { apn: [id], $select: [fields], $limit: ['2'] }
}
function matches(rows, id) {
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.apn === id &&
    Object.keys(rows[0]).every(k => fields.split(',').includes(k))
}

function validPoint(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x > -94.7 && x < -94.05 && y > 38.35 && y < 38.88
}
function component(s) {
  return /^[A-Z0-9-]+$/.test(clean(s)) && !unknown.test(clean(s)) && !/^0+$/.test(clean(s)) ? clean(s) : null
}

const clean = s => typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : ''
const unknown = /\b(?:NONE|UNKNOWN|NULL|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NO ADDRESS|VACANT|UNK|TEST|PENDING|N\/A|NA|UNADDRESSED|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TBA|PLACEHOLDER)\b/
function address(line, city, zip) {
  const street = clean(line)
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)(?: (N|S|E|W|NW|NE|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+)| (BLD[G]? [A-Z0-9-]+))?$/.exec(street)
  if (!m || unknown.test(street + ' ' + city) || /^0+$/.test(m[3]) ||
      /\b(?:N|S|E|W|NW|NE|SE|SW|APT|STE|UNIT|SUITE|BLDG?|PO BOX)\b/.test(m[3]) ||
      (m[6] && /^0+$/.test(m[6])) || (zip && !/^64\d{3}(-\d{4})?$/.test(zip))) return null
  return {
    street_number: m[1], street_pre_directional_text: m[2] || null,
    street_name: m[3], street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null, unit_identifier: m[6] || m[7] || null,
    city_name: city, state_code: 'MO', county_name: 'Cass', country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) && !zip.endsWith('-0000') ? zip.slice(6) : null,
    route_number: null,
  }
}

export async function handler(ctx) {
  const { input, readCapture, writeJson, writeRelationship, block, retry, reject, skip } = ctx
  const entries = input?.captures?.captures
  if (!Array.isArray(entries)) return block('UNSUPPORTED_ARCHIVE')
  if (entries.length !== 1 || entries[0]?.name !== 'source') return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.source) return block('EMBED_CAPTURES_REQUIRED')
  const req = entries[0].request
  const q = req?.multiValueQueryString
  // The CLI leaves request_identifier null for direct parcel_id inputs.
  const id = q?.apn?.[0]
  if (!validId(id) || (input.captures.request_identifier != null &&
      input.captures.request_identifier !== id)) return reject('INVALID_REQUEST_ID')
  const expected = query(id)
  if (req?.method !== 'GET' || req.url !== url || !q ||
      Object.keys(req).sort().join() !== 'method,multiValueQueryString,url' ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) ||
        q[k].length !== 1 || q[k][0] !== expected[k][0])) return reject('REQUEST_MISMATCH')
  const raw = await readCapture('source')
  let data
  try { data = JSON.parse(raw) } catch { return reject('INVALID_JSON') }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  if (!matches(data, id)) return reject('INVALID_OR_AMBIGUOUS_RESPONSE')

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  async function evidence(name) {
    await writeJson('source_http_request', req)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
    const args = Object.keys(expected).map(k =>
      encodeURIComponent(k) + '=' + encodeURIComponent(q[k][0]).replaceAll("'", '%27'))
    await emit('file', { name, original_url: url + '?' + args.join('&') })
  }

  const a = data[0]
  if (a.fraction || typeof a.addr !== 'string' || !/^[1-9]\d*$/.test(a.addr) ||
      typeof a.kivapin !== 'string' || !/^[1-9]\d*$/.test(a.kivapin) ||
      clean(a.address) !== clean([a.addr, a.prefix, a.street, a.street_type, a.suite].join(' ')))
    return reject('INCONSISTENT_CITY_PARCEL')
  // This city layer reports no situs city or postal code.
  const site = address(a.address, null, null)
  if (!site || site.street_name !== clean(a.street) || site.street_number !== a.addr ||
      clean(site.street_pre_directional_text) !== clean(a.prefix) ||
      clean(site.street_suffix_type) !== clean(a.street_type)) return reject('INVALID_CITY_SITUS')
  const prop = {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: clean(a.legal) || null,
  }
  if (clean(a.platname) && !unknown.test(clean(a.platname))) prop.subdivision = clean(a.platname)
  // Keep the explicitly labeled survey section. Unlabeled numbers do not establish township or range.
  const sections = [...clean(a.legal).matchAll(/\bSEC(?:TION)?\.?\s+(0?[1-9]|[12]\d|3[0-6])\b/g)]
  const section = sections.length === 1 ? sections[0][1] : null
  const loc = { lot: component(a.lot), block: component(a.block), township: null, section, range: null }
  if (!loc.lot && !loc.block && !section) return reject('MISSING_PARCEL_LOCATION')
  if (a.the_geom?.type !== 'MultiPolygon' || !Array.isArray(a.the_geom.coordinates) ||
      a.the_geom.coordinates.some(p => !Array.isArray(p) || !p.length)) return reject('INVALID_CITY_GEOMETRY')
  const rings = a.the_geom.coordinates.flat()

  // The schema can represent a single closed ring only. Never fill holes or discard islands.
  if (!Array.isArray(rings) || !rings.length || rings.some(ring =>
      !Array.isArray(ring) || ring.length < 4 ||
      ring.some(p => !Array.isArray(p) || !validPoint(p[0], p[1])) ||
      ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1] ||
      new Set(ring.map(p => p[0] + ',' + p[1])).size < 3)) return reject('INVALID_BOUNDARY')
  const polygon = rings.length === 1 ? rings[0].map(([longitude, latitude]) => ({ longitude, latitude })) : null

  await evidence('Kansas City Missouri parcel GIS')
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    await emit('geometry', { polygon, latitude: loc.latitude ?? null, longitude: loc.longitude ?? null })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
}
