const layer = 'https://services.arcgis.com/EeYBJFxLdUojipYa/arcgis/rest/services/Public_Parcels/FeatureServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const feature = data.features[0]
  if (typeof id !== 'string' || !/^\d{9}$/.test(id) || /^0+$/.test(id) || feature.attributes?.APN !== id)
    throw invalidSourceRecord;
  if (data.spatialReference?.wkid !== 4326) throw Error('Unexpected coordinate system')
  return feature
}
const clean = val => String(val ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const suffixes = 'ALY AVE BLVD CIR CT DR EXPY FWY HWY LN LOOP PKWY PL PLZ RD SQ ST TER TRL WAY CT CV PT ROW PATH RTE RUN WALK XING'.split(' ')
function street(raw) {
  const match = /^(\d+[A-Z]?) (.+?)(?: (?:#|UNIT |APT |STE )\s*([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(clean(raw))
  if (!match || /^0+/.test(match[1]) || /\b(?:UNKNOWN|UNASSIGNED|VARIOUS|VACANT|TBD|NONE|UNAVAILABLE|NULL|UNIT|APT|STE|SUITE|LOT|SPACE|NO ADDRESS|PO BOX)\b|[^A-Z0-9 '.-]/.test(match[2]) ||
      match[3] && /^(?:\d+-\d+|UNKNOWN|NONE|TBD|0+)$/.test(match[3])) throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const pre = /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null
  const end = parts.at(-1)
  const suffix = suffixes.includes(end) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      (!suffix && parts.some(word => suffixes.includes(word)))) throw Error('Ambiguous street name')
  return {
    street_number: match[1], street_name: name, street_pre_directional_text: pre,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: null, unit_identifier: match[3] || null, route_number: null,
    city_name: null, postal_code: null, plus_four_postal_code: null,
    county_name: 'Stanislaus', state_code: 'CA', country_code: 'US',
  }
}
function writer({input, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function evidence(name, request) {
    await writeJson('source_http_request', request)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[name])
  }
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  return {link, evidence, emit}
}

function situs(a) {
  const site = street(a.Situs_Address)
  for (const [column, key] of [['Situs_Number','street_number'], ['Situs_Dir','street_pre_directional_text'],
      ['Situs_Street','street_name'], ['Situs_Suffix','street_suffix_type']]) {
    if (clean(a[column]) && clean(a[column]) !== clean(site[key])) throw invalidSourceRecord;
  }
  const city = clean(a.Situs_City)
  const place = /^([A-Z '-]+?) CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(city)
  if (city && (!place || /^(?:UNKNOWN|NONE|TBD|UNASSIGNED|N A)$/.test(place[1]))) throw Error('Invalid situs city')
  const postal = clean(a.Situs_Zip)
  if (postal && (!/^9\d{4}$/.test(postal) || (place?.[2] && place[2] !== postal))) throw Error('Conflicting situs ZIP')
  site.city_name = place?.[1] || null
  site.postal_code = postal || place?.[2] || null
  site.plus_four_postal_code = place?.[3] || null
  const town = clean(a.Jurisdiction)
  if (['CERES','HUGHSON','MODESTO','NEWMAN','OAKDALE','PATTERSON','RIVERBANK','TURLOCK','WATERFORD'].includes(town))
    site.municipality_name = town
  return site
}

// StatedArea has no unit column. Only use it when the parcel boundary
// independently confirms the scale. Never convert GIS acreage into deed area.
function lot(area, polygon) {
  if (!(area > 0) || !polygon) return
  const p = polygon[0]
  const scale = 111320 * 110990 * Math.cos(p.latitude * Math.PI / 180) / 0.09290304
  const sqft = Math.abs(polygon.slice(1).reduce((sum, v, i) =>
    sum + (polygon[i].longitude - p.longitude) * (v.latitude - p.latitude)
      - (v.longitude - p.longitude) * (polygon[i].latitude - p.latitude), 0)) * scale / 2
  const inFeet = Number.isInteger(area) && Math.abs(area / sqft - 1) < 0.05
  const inAcres = Math.abs(area * 43560 / sqft - 1) < 0.05
  if (!inFeet && !inAcres) return
  return {
    lot_type: area > (inFeet ? 10890 : 0.25) ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_area_sqft: inFeet ? area : null, lot_size_acre: inAcres ? area : undefined,
    lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
    fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
    driveway_condition: null, lot_condition_issues: null,
  }
}
function point(longitude, latitude) {
  if (!(Number.isFinite(longitude) && longitude > -122 && longitude < -119 &&
        Number.isFinite(latitude) && latitude > 36 && latitude < 39)) throw invalidSourceRecord;
  return {longitude, latitude}
}
async function mapPreparedRecord(ctx) {
  const {input, readCapture} = ctx
  const [cap] = input.captures.captures
  const req = cap?.request
  const where = req?.multiValueQueryString?.where
  const id = /^APN='(\d{9})'$/.exec(where?.[0])?.[1]
  if (!id || where.length !== 1 || req.method !== 'GET' || req.url !== layer ||
      cap.name !== 'parcel' || input.captures.captures.length !== 1) throw invalidSourceRecord;
  const f = parcel(JSON.parse(await readCapture('parcel')), id)
  const a = f.attributes
  const address = situs(a)
  const property = {parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null}
  if (clean(a.Zoning) && !/^(?:CITY OF |UNKNOWN$|NONE$|N\/A$)/.test(clean(a.Zoning))) property.zoning = a.Zoning.trim()
  const {link, evidence, emit} = writer(ctx)
  await evidence('parcel', req)
  await emit('property', property)
  await emit('parcel', {parcel_identifier: id})
  await emit('normalized_address', address)
  await link('property_has_parcel', 'property', 'parcel')
  await link('property_has_address', 'property', 'normalized_address')
  const geometry = f.centroid ? point(f.centroid.x, f.centroid.y) : {}
  if (f.centroid) {
    await emit('location', {township: null, range: null, section: null, block: null, ...geometry})
    await link('property_has_location', 'property', 'location')
  }
  const rings = f.geometry?.rings
  if (rings?.length === 1) {
    const ring = rings[0]
    if (ring.length < 4 || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) throw invalidSourceRecord;
    geometry.polygon = ring.map(v => point(v[0], v[1]))
  }
  if (Object.keys(geometry).length) {
    await emit('geometry', geometry)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const size = lot(a.StatedArea, geometry.polygon)
  if (size) {
    await emit('lot', size)
    await link('property_has_lot', 'property', 'lot')
  }
  await emit('file', {name: 'Stanislaus County Public Parcels ' + id, original_url: input.captures.sourceUrl.replaceAll('*','%2A')})
  await link('property_has_file', 'property', 'file')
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
