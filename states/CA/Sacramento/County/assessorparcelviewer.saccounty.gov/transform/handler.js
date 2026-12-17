function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  const tokens = String(line ?? '').trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = tokens.length > 1 ? suffixes.find(s => s.toUpperCase() === tokens.at(-1)) : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const zip = clean(postal)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  const town = clean(city)?.toUpperCase()
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: tokens.some(s => direction.test(s)) ? null : clean(tokens.join(' ')),
    street_suffix_type: suffix ?? null, route_number: null, unit_identifier: clean(unit),
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const requestFor = name => input.captures.captures.find(c => c.name === name)?.request
  async function source(name, entities) {
    const key = 'source_http_request_' + name
    await writeJson(key, requestFor(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
  const parcel = JSON.parse(await readCapture('parcel'))
  const id = parcel?.APN
  const base = 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/'
  if (!/^\d{14}$/.test(id) || requestFor('parcel')?.url !== base + 'public/' + id) {
    throw Error('Assessor parcel mismatch')
  }
  await writeJson('property', {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: clean(parcel.LongLegalDescription),
    subdivision: clean(parcel.SubdivisionName),
  })
  await writeJson('normalized_address', address(parcel.SitusAddress1, parcel.City, parcel.SitusZip, parcel.Unit))
  await link('property_has_address', 'property', 'normalized_address')

  // Use the midpoint of the parcel bounds as an approximate location.
  const rings = parcel.Geometry?.polygons?.flatMap(p => p.rings) ?? []
  const points = rings.flatMap(r => r.coordinates).filter(p => Number.isFinite(p.X) && Number.isFinite(p.Y))
  const location = { block: clean(parcel.Block), lot: clean(parcel.Lot), township: null, range: null, section: null }
  if (points.length && points.every(p => Math.abs(p.X) <= 180 && Math.abs(p.Y) <= 90)) {
    const midpoint = values => (Math.min(...values) + Math.max(...values)) / 2
    location.latitude = midpoint(points.map(p => p.Y))
    location.longitude = midpoint(points.map(p => p.X))
  }
  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  const propertyEntities = ['property', 'normalized_address', 'location']
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  propertyEntities.push('parcel')

  if (Number.isFinite(parcel.LotSize) && parcel.LotSize >= 1) {
    await writeJson('lot', {
      lot_area_sqft: Math.round(parcel.LotSize), lot_size_acre: parcel.LotSize / 43560,
      lot_type: parcel.LotSize > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
    propertyEntities.push('lot')
  }
  // A single polygon cannot represent holes or disjoint parcel components.
  if (rings.length === 1 && points.length >= 3 && location.latitude != null) {
    await writeJson('geometry', { polygon: points.map(p => ({ latitude: p.Y, longitude: p.X })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
    propertyEntities.push('geometry')
  }
  await source('parcel', propertyEntities)
}
