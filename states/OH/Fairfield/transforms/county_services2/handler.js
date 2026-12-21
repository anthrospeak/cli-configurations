const valid = id => typeof id === 'string' && /^(?!0{10}|9{10})\d{10}$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city))) ||
      (zip !== null && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Fairfield', state_code: 'OH', country_code: 'US'
  }
}

const inCounty = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -82.9 && x < -82.3 && y > 39.5 && y < 40.05
// Ohio Geographically Referenced Information Program, Statewide Parcels Public View.
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const query = id => ({where:["County='Fairfield' AND LocalParcelID='" + id + "'"],
  outFields:['*'], returnGeometry:['true'], returnCentroid:['true'], outSR:['4326'], f:['json']})

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const {attributes:a, geometry, centroid} = data.features[0]
  if (a.County !== 'Fairfield' || a.LocalParcelID !== id || a.StateParcelID !== '39045-' + id ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://auditorrealestate.fairfieldcountyohio.gov/Parcel?Parcel=' + id))
    throw invalidSourceRecord;
  // The statewide export separates the street and locality by two spaces.
  const parts = /^(.+)\s{2,}([A-Z][A-Z' -]+?)\s+(43\d{3}(?:-\d{4})?)$/.exec(a.SitusAddressAll?.trim().toUpperCase())
  const streetOnly = /^(.+)[ ]{3,}$/.exec(a.SitusAddressAll)
  if (!parts && !streetOnly) throw Error('Unrecognized statewide address')
  if (parts && ( /\s{2,}/.test(parts[2]) || direction.test(parts[2]) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)\b/.test(parts[2]))) throw invalidSourceRecord;
  const address = parts ? site(clean(parts[1]), parts[2], parts[3]) : site(clean(streetOnly[1]))
  if (data.spatialReference?.wkid !== 4326 || !inCounty(centroid?.x, centroid?.y))
    throw Error('Invalid Fairfield parcel centroid')
  return {a, address, geometry, centroid}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.LocalParcelID
  const {a, address, geometry, centroid} = parcel(data, id)
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document','source_http_request',input.capture_documents.source)
  await emit('normalized_address', address)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')
  await emit('file', {name:'OGRIP statewide parcel ' + id, original_url})

  const label = clean(a.StateLUC)
  const residential = /^5[0-9]{2}: RES-/.test(label)
  await emit('property', {parcel_identifier:id, property_type:'LandParcel',
    property_legal_description_text:null, property_usage_type:residential ? 'Residential' : undefined,
    number_of_units:label === '510: RES-SINGLE FAMILY' ? 1 : undefined})
  await emit('location', {township:null, range:null, section:null, block:null,
    longitude:centroid.x, latitude:centroid.y})
  if (a.CAMADataSite) {
    await emit('file', {name:'Fairfield County Auditor parcel ' + id, original_url:a.CAMADataSite}, 'file_auditor')
    await link('property_has_file','property','file_auditor')
  }
  await link('property_has_file','property','file')
  await link('property_has_address','property','normalized_address')
  await link('property_has_location','property','location')
  await emit('parcel', {parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  // A single polygon entity cannot encode multiple parts or interior holes.
  if (geometry?.rings?.length === 1) {
    const points = geometry.rings[0]
    if (data.spatialReference?.wkid !== 4326 || points.length < 4 ||
        points.some(([x,y]) => !inCounty(x,y)) ||
        points[0][0] !== points.at(-1)[0] || points[0][1] !== points.at(-1)[1])
      throw Error('Invalid parcel boundary')
    await emit('geometry', {polygon:points.map(([longitude,latitude]) => ({longitude,latitude}))})
    await link('parcel_has_geometry','parcel','geometry')
  }
  const acreage = a.LandArea
  const sqft = Math.round(a.Shape__Area)
  if (acreage > 0 || sqft > 0) {
    await emit('lot', {lot_size_acre:acreage > 0 ? acreage : undefined,
      lot_area_sqft:sqft > 0 ? sqft : null, lot_type:null,
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null,
      fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
      driveway_condition:null, lot_condition_issues:null})
    await link('property_has_lot','property','lot')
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
