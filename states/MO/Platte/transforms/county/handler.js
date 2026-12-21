const base = 'https://services1.arcgis.com/KmJDXpGrpwi7VXID/arcgis/rest/services/'
const valid = id => typeof id === 'string' && /^(?!0+[-.0]+$)\d{2}-\d\.\d-\d{2}-\d{3}-\d{3}-\d{3}\.\d{3}$/.test(id)
function request(layer, id) {
  const [service, key, fields] = layer
  return {
    url: base + service + '/query', method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"], outFields: [fields], f: ['json'], resultRecordCount: ['2'],
      returnGeometry: [key === 'PARCELNUM' ? 'true' : 'false'],
      ...(key === 'PARCELNUM' ? { returnCentroid: ['true'], outSR: ['4326'] } : {}),
    },
  }
}
function single(data, layer, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) ||
      data.features.length !== 1) return null
  const a = data.features[0]?.attributes
  if (a?.[layer[1]] !== id || Object.keys(a).sort().join() !== layer[2].split(',').sort().join()) return null
  return a
}
const parcels = ['GovBuilt_Parcels/FeatureServer/30', 'PARCELNUM',
  'PARCELNUM,SITUS_Address,LEGAL,SUBDIV,SECTION,TOWNSHIP,PCLRANGE,BLOCK,LOT,LANDACRES']
const points = ['AddressPoints/FeatureServer/4', 'ParcelNum',
  'ParcelNum,Label,AddNUM,HNS,PRD,RD,STS,POD,Bldg,Flr,UnitNum,Apt,State,City,ZIP,ZIP4']
const layers = { parcels, points }
const clean = value => typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, ' ') : ''
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString
  const wanted = expected.multiValueQueryString
  return actual?.method === 'GET' && actual.url === expected.url && Object.keys(actual).length === 3 &&
    q && Object.keys(q).length === Object.keys(wanted).length &&
    Object.keys(wanted).every(k => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === wanted[k][0])
}
function sameSite(a, b) {
  return a.PARCELNUM === b.ParcelNum && !!clean(a.SITUS_Address) &&
    clean(a.SITUS_Address) === clean(b.Label)
}

const placeholder = /\b(?:UNKNOWN|UNNAMED|NONE|NULL|NA|N\/A|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|TBD|NO ADDRESS|NO NAME|TEST|PENDING|UNK|VACANT|PO BOX|PLACEHOLDER)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'AVE BLVD ST RD TER PL LN DR CT CIR WAY TRL PKWY EXPY HWY SQ PT PASS LOOP TRFY FWY ROW WALK XING HLS VW CV PLZ PATH RUN HTS RDG'.split(' ')
function address(b) {
  const number = clean(b.AddNUM), pre = clean(b.PRD), name = clean(b.RD)
  const suffix = clean(b.STS), post = clean(b.POD), city = clean(b.City), zip4 = clean(b.ZIP4)
  const line = [number, pre, name, suffix, post].filter(Boolean).join(' ')
  if (Object.entries(b).some(([key, value]) => key !== 'Flr' && value != null && typeof value !== 'string') ||
      !/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) || (post && !direction.test(post)) ||
      !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) || /^0+$/.test(name) || !suffixes.includes(suffix) ||
      !/^[A-Z][A-Z '.-]+$/.test(city) || b.State !== 'MO' || !/^64\d{3}$/.test(b.ZIP) ||
      (zip4 && !/^\d{4}$/.test(zip4)) || placeholder.test(line + ' ' + city) ||
      /\b(?:APT|UNIT|BLDG|STE|SUITE)\b/.test(name) || clean(b.Label) !== line ||
      [b.HNS, b.Bldg, b.UnitNum, b.Apt].some(clean) || b.Flr) return null
  return {
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post || null, unit_identifier: null, route_number: null,
    city_name: city, state_code: b.State, postal_code: b.ZIP,
    plus_four_postal_code: zip4 && zip4 !== '0000' ? zip4 : null,
    county_name: 'Platte', country_code: 'US',
  }
}

// Census TIGERweb county extent, rounded outwards in WGS84.
function inside(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= -95.10289 && x <= -94.60034 &&
    y >= 39.15370 && y <= 39.53335
}
function boundary(data) {
  const { centroid, geometry } = data.features[0]
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      (data.spatialReference.latestWkid ?? 4326) !== 4326 || !inside(centroid?.x, centroid?.y) ||
      !Array.isArray(geometry?.rings) || !geometry.rings.length) return null
  const polygons = []
  for (const ring of geometry.rings) {
    if (!Array.isArray(ring) || ring.length < 4 ||
        ring.some(p => !Array.isArray(p) || p.length !== 2 || !inside(...p)) ||
        ring[0].join() !== ring.at(-1).join()) return null
    // A counterclockwise interior ring cannot be emitted as a second land parcel.
    let area = 0
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i-1][0]) * (ring[i][1] + ring[i-1][1])
    if (area <= 0) return null
    polygons.push(ring.map(([longitude, latitude]) => ({ longitude, latitude })))
  }
  return { centroid, polygons }
}
function component(value) {
  const s = clean(value)
  return /^[A-Z0-9]+$/.test(s) && !/^0+$/.test(s) && !placeholder.test(s) ? s : null
}
function href(req) {
  return req.url + '?' + Object.entries(req.multiValueQueryString)
    .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27')).join('&')
}

export async function handler(ctx) {
  const { input, readCapture, writeJson, writeRelationship, reject, retry, block } = ctx
  const archive = input?.captures, caps = archive?.captures, assembly = archive?.assembly
  if (!Array.isArray(caps)) return block('UNSUPPORTED_ARCHIVE')
  const id = archive.request_identifier
  if (!valid(id) || assembly?.dataset !== 'sites' || assembly.assembler !== 'by_apn' ||
      assembly.record_key !== id || input.parcel?.parcel_identifier !== id ||
      !Array.isArray(assembly.sources) || assembly.sources.length !== 2 || caps.length !== 2)
    return reject('INVALID_ASSEMBLY')
  const rows = {}, requests = {}, data = {}
  for (const [name, layer] of Object.entries(layers)) {
    const c = caps.find(c => c?.name === name), p = c?.provenance
    const s = assembly.sources.find(s => s?.source_id === name)
    const expected = request(layer, id)
    if (s?.key !== id || !/^[a-f0-9]{64}$/.test(s.sha256) || p?.kind !== 'capture' ||
        p.input_sha256 !== s.sha256 || p.source_id !== name || p.input_key !== id ||
        p.original_name !== name || !sameRequest(c.request, expected) ||
        !sameRequest(p.original_request, expected)) return reject('INVALID_SOURCE_PROVENANCE')
    if (!input.capture_documents?.[name]) return block('EMBED_CAPTURES_REQUIRED')
    const raw = await readCapture(name)
    try { data[name] = JSON.parse(raw) } catch { return reject('INVALID_JSON') }
    if ([429, 502, 503, 504].includes(data[name]?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
    rows[name] = single(data[name], layer, id)
    if (!rows[name]) return reject('INVALID_OR_AMBIGUOUS_SOURCE')
    requests[name] = c.request
  }
  const a = rows.parcels, b = rows.points
  const site = address(b)
  if (!site || !sameSite(a, b)) return reject('MISSING_OR_CONFLICTING_SITUS')
  const legal = clean(a.LEGAL)
  if (/\bUNITS?\b/.test(legal)) return reject('AMBIGUOUS_UNIT')
  if (Object.entries(a).some(([k, v]) => k !== 'LANDACRES' && v != null && typeof v !== 'string') ||
      (a.LANDACRES != null && (!Number.isFinite(a.LANDACRES) || a.LANDACRES < 0)))
    return reject('INVALID_PARCEL_FIELDS')
  const shape = boundary(data.parcels)
  if (!shape) return reject('INVALID_BOUNDARY_OR_CENTROID')
  const property = { parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: legal && !placeholder.test(legal) ? legal : null }
  if (clean(a.SUBDIV) && !placeholder.test(clean(a.SUBDIV))) property.subdivision = clean(a.SUBDIV)
  const location = {
    latitude: shape.centroid.y, longitude: shape.centroid.x,
    township: component(a.TOWNSHIP), range: component(a.PCLRANGE),
    section: /^(?:0?[1-9]|[12]\d|3[0-6])$/.test(clean(a.SECTION)) ? clean(a.SECTION) : null,
    lot: component(a.LOT), block: component(a.BLOCK),
  }

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function entity(type, value, source = 'parcels', name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  for (const [name, req] of Object.entries(requests)) {
    await writeJson('source_http_request_' + name, req)
    await link('source_http_request_has_source_document', 'source_http_request_' + name, input.capture_documents[name])
    await entity('file', { name: 'Platte County GIS ' + name, original_url: href(req) }, name, 'file_' + name)
  }
  await entity('property', property)
  for (const name of Object.keys(requests)) await link('property_has_file', 'property', 'file_' + name)
  await link('property_has_address', 'property', await entity('normalized_address', site, 'points'))
  await link('property_has_location', 'property', await entity('location', location))
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }))
  for (const [i, polygon] of shape.polygons.entries())
    await link('parcel_has_geometry', 'parcel', await entity('geometry', { polygon }, 'parcels', 'geometry_' + i))
  if (a.LANDACRES > 0 && !/\bCONDO/.test(legal)) {
    await link('property_has_lot', 'property', await entity('lot', {
      lot_size_acre: a.LANDACRES,
      lot_type: a.LANDACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: null, lot_length_feet: null, lot_width_feet: null, landscaping_features: null,
      view: null, fencing_type: null, fence_height: null, fence_length: null,
      driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    }))
  }
}
