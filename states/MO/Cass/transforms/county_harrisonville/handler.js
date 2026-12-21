const url = 'https://services7.arcgis.com/nqa85ZDSsMNrKusD/arcgis/rest/services/Parcels2026/FeatureServer/0/query'

const fields = 'PARCELID,Address,HseNum,City,State,Zip,Class,Legal,Lot,Block,SubDiv,Section_,DeedAcre,SaleDate'
const validId = id => typeof id === 'string' && /^(?!0+$)\d{18}$/.test(id)
function query(id) {
  return {
    f: ['json'], where: ["PARCELID='" + id + "'"], outFields: [fields],
    returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function matches(data, id) {
  const a = data?.features?.[0]?.attributes
  return !data?.error && !data?.exceededTransferLimit &&
    Array.isArray(data?.features) && data.features.length === 1 &&
    a?.PARCELID === id && Object.keys(a).length === fields.split(',').length &&
    fields.split(',').every(k => Object.hasOwn(a, k))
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
  const id = /^PARCELID='(\d{18})'$/.exec(q?.where?.[0])?.[1]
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

  const { attributes: a, geometry, centroid } = data.features[0]
  if (clean(a.State) !== 'MO' || !/^[A-Z][A-Z '-]+$/.test(clean(a.City)) ||
      !/^[1-9]\d*[A-Z]?$/.test(clean(a.HseNum)) || !clean(a.Address) ||
      !clean(a.Zip)) return reject('INCOMPLETE_SITUS')
  const site = address(a.HseNum + ' ' + a.Address, clean(a.City), clean(a.Zip))
  if (!site) return reject('UNSUPPORTED_SITUS')
  if (!Number.isFinite(a.DeedAcre ?? 0) || a.DeedAcre < 0) return reject('INVALID_ACREAGE')
  const legal = clean(a.Legal)
  const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  if (units.some(m => m[1] !== site.unit_identifier) || /\bUNITS\b/.test(legal))
    return reject('AMBIGUOUS_UNIT')
  const prop = {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: legal && !unknown.test(legal) ? legal : null,
  }
  if (clean(a.SubDiv) && !unknown.test(clean(a.SubDiv))) prop.subdivision = clean(a.SubDiv)
  if (['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.Class))
    prop.property_usage_type = a.Class
  if (data.spatialReference?.wkid !== 4326 || !validPoint(centroid?.x, centroid?.y))
    return reject('INVALID_PARCEL_COORDINATES')
  const loc = {
    latitude: centroid.y, longitude: centroid.x, township: null, range: null,
    section: /^(?:0?[1-9]|[12]\d|3[0-6])$/.test(clean(a.Section_)) ? clean(a.Section_) : null,
    block: component(a.Block), lot: component(a.Lot),
  }
  // Only the published SaleDate supports a transfer. No link to the current book/page is implied.
  let sale = null
  if (a.SaleDate != null && a.SaleDate !== 0 && a.SaleDate !== Date.UTC(1900, 0, 1)) {
    if (!Number.isSafeInteger(a.SaleDate) || a.SaleDate < Date.UTC(1901, 0, 1) ||
        a.SaleDate > Date.now() || a.SaleDate % 86400000 !== 0) return reject('INVALID_SALE_DATE')
    sale = { ownership_transfer_date: new Date(a.SaleDate).toISOString().slice(0, 10) }
  }
  const rings = geometry?.rings

  // The schema can represent a single closed ring only. Never fill holes or discard islands.
  if (!Array.isArray(rings) || !rings.length || rings.some(ring =>
      !Array.isArray(ring) || ring.length < 4 ||
      ring.some(p => !Array.isArray(p) || !validPoint(p[0], p[1])) ||
      ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1] ||
      new Set(ring.map(p => p[0] + ',' + p[1])).size < 3)) return reject('INVALID_BOUNDARY')
  const polygon = rings.length === 1 ? rings[0].map(([longitude, latitude]) => ({ longitude, latitude })) : null

  await evidence('Harrisonville Missouri parcel GIS')
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  if (sale) {
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    await emit('geometry', { polygon, latitude: loc.latitude ?? null, longitude: loc.longitude ?? null })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }

  if (a.DeedAcre > 0 && !site.unit_identifier && !/\bCONDO/.test(legal)) {
    await emit('lot', {
      lot_size_acre: a.DeedAcre,
      lot_type: a.DeedAcre > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: null, lot_length_feet: null, lot_width_feet: null,
      landscaping_features: null, view: null, fencing_type: null, fence_height: null,
      fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
}
