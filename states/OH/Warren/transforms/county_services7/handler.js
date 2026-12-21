// Warren County GIS Department, AGO_WarrenCounty (LutzSurveying, November 2026).
const url = 'https://services7.arcgis.com/qWymSnMRrQR7OiJ3/ArcGIS/rest/services/AGO_WarrenCounty/FeatureServer/3/query'
const valid = id => typeof id === 'string' && /^(?!0{11})\d{11}$/.test(id)
const query = id => ({
  where: ['PARNUM=' + Number(id)], outFields: ['*'], returnGeometry: ['true'],
  returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const missing = /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|UNNUMBERED|UNSPECIFIED|NONAME|NOT KNOWN|NOT PROVIDED|WITHHELD|MISSING|PLACEHOLDER|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NONE|NULL|NO NAME|NO STREET|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|N A|PO BOX|P O BOX|ADDRESS|UNDEFINED|REDACTED|UNDETERMINED|X+)\b/
const suffixes = {
  ROAD:'Rd', STREET:'St', LANE:'Ln', WAY:'Way', DRIVE:'Dr', BOULEVARD:'Blvd', PLACE:'Pl',
  AVENUE:'Ave', CIRCLE:'Cir', COURT:'Ct', TRAIL:'Trl', PIKE:'Pike', TERRACE:'Ter', RUN:'Run',
  PARKWAY:'Pkwy', SQUARE:'Sq', LOOP:'Loop', PATH:'Path', RIDGE:'Rdg', POINT:'Pt', TRACE:'Trce',
  WALK:'Walk', COVE:'Cv', CROSSING:'Xing', HIGHWAY:'Hwy', PASS:'Pass', VIEW:'Vw'
}
function situs(a) {
  const number = String(a.STREET_NBR)
  const pre = clean(a.STREET_DIR)
  const street = clean(a.STREET_NAME)
  const type = clean(a.STREET_TYPE)
  const line = clean(a.ADDRESS_LINE_1)
  const place = clean(a.ADDRESS_LINE_2)
  const municipality = clean(a.MUNICIPALITY_NAME)
  const base = [number, pre, street, type].filter(Boolean).join(' ')
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const city = /^([A-Z][A-Z .'-]+) (45\d{3})(?:-(\d{4}))?$/.exec(place)
  if (/^9{5,}$/.test(number) || !/^[1-9]\d{0,5}$/.test(number) || clean(a.STREET_FRCTN) ||
      (pre && !/^(?:N|NE|E|SE|S|SW|W|NW)$/.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|AND|OR|N|S|E|W|NW|NE|SW|SE)\b/.test(street) ||
      !Object.hasOwn(suffixes, type) || line !== base + (unit?.[0] || '') ||
      (unit && /^(0+|APT|UNIT|STE|SUITE)$/.test(unit[1])) ||
      !city || city[2] === '45000' || /\b(?:UNIT|APT|SUITE|STE|OH)\b/.test(city[1]) || (municipality && !/^[A-Z][A-Z .'-]+$/.test(municipality)) ||
      [line, place, municipality].some(s => missing.test(s.replaceAll('.', ''))))
    throw invalidSourceRecord;
  return {
    street_number:number, street_pre_directional_text:pre || null, street_name:street,
    street_suffix_type:suffixes[type], street_post_directional_text:null, route_number:null,
    unit_identifier:unit?.[1] || null, city_name:city[1],
    ...(municipality ? {municipality_name:municipality} : {}),
    postal_code:city[2], plus_four_postal_code:city[3] || null,
    county_name:'Warren', state_code:'OH', country_code:'US'
  }
}
function inside(x,y) {
  return Number.isFinite(x) && Number.isFinite(y) && x > -84.38 && x < -83.93 && y > 39.23 && y < 39.61
}
function parcel(data, id) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  // PARNUM is numeric. SDWLL_NBR preserves the first ten digits, including leading zeros.
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      !Number.isSafeInteger(a?.PARNUM) || a.PARNUM !== Number(id) || a.SDWLL_NBR !== id.slice(0,10) ||
      typeof a.MSIDWL !== 'string' || !/^\d+$/.test(a.MSIDWL) || Number(a.MSIDWL) !== a.MACCT)
    throw invalidSourceRecord;
  const {geometry, centroid} = feature
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !inside(centroid?.x, centroid?.y) || !geometry?.rings?.length ||
      geometry.rings.some(r => r.length < 4 || JSON.stringify(r[0]) !== JSON.stringify(r.at(-1)) ||
        r.some(([x,y]) => !inside(x,y))))
    throw invalidSourceRecord;
  return {a, address:situs(a), centroid, rings:geometry.rings}
}

// Keep only a complete, explicitly comma-delimited owner. A trailing first
// name or initial without its own surname cannot establish a second person.
function owner(text) {
  if (/\b(?:TRUST|TRUSTEE|ESTATE|HEIRS|ET AL|UNKNOWN|REDACTED|SURV)\b/.test(text)) return
  const names = text.split(/\s*[;&]\s*/).filter(t => t.includes(','))
  if (names.length === 1 && /[;&]/.test(text)) text = names[0]
  if (/[;&/]/.test(text)) return
  if (/^[A-Z0-9.' -]+,? (?:LLC|LTD|INC|CORP|CORPORATION)\.?$/.test(text) && !/\bAND\b/.test(text))
    return ['company', {name:text, sunbiz_document_number:null}]
  const m = /^([A-Z]{2,}), ([A-Z]{2,})(?: ([A-Z]+)\.?)?$/.exec(text)
  if (!m || /\b(?:BANK|CITY|COUNTY|STATE|COMPANY|LLC|JR|SR|III|II|IV|AND)\b/.test(text)) return
  const title = s => s && s[0] + s.slice(1).toLowerCase()
  return ['person', {last_name:title(m[1]), first_name:title(m[2]), middle_name:title(m[3]) || null,
    suffix_name:null, prefix_name:null, birth_date:null, us_citizenship_status:null, veteran_status:null}]
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const [c,...extra] = input.captures.captures
  const request = c?.request
  const q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel'))
  const id = String(data.features?.[0]?.attributes?.PARNUM).padStart(11, '0')
  const {a, address, centroid, rings} = parcel(data, id)
  const expected = query(id)
  if (extra.length || c.name !== 'parcel' || request?.url !== url || request.method !== 'GET' ||
      request.body != null || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_to_' + to})
  async function emit(type, value, relation, from = 'property') {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
    if (relation) await link(relation, from, type)
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const use = clean(a.USE_CODE_DSC)
  const single = /^(510|511|512|513|514|515)-S(?:INGLE|GL\.) FAMILY DWG/.test(use)
  const vacant = /^500-RESIDENTIAL VACANT/.test(use)
  const usage = {3:'Industrial',4:'Commercial',5:'Residential'}[use[0]]
  await emit('property', {
    parcel_identifier:id, property_type:'LandParcel', property_usage_type:usage,
    property_legal_description_text:clean(a.LEGAL_DESCRIPTION) || null, subdivision:clean(a.SUBDV) || null,
    build_status:vacant ? 'VacantLand' : single || /^599-OTHER RESIDENTIAL STRUCTURE/.test(use) ? 'Improved' : undefined,
    number_of_units:single ? 1 : undefined, number_of_units_type:single ? 'One' : undefined
  })
  await emit('parcel', {parcel_identifier:id}, 'property_has_parcel')
  await emit('normalized_address', address, 'property_has_address')
  await emit('location', {longitude:centroid.x, latitude:centroid.y, township:clean(a.TOWN) || null,
    range:clean(a.RANGE) || null, section:clean(a.SECTION) || null, block:null,
    lot:clean(a.LOT_NUMBER) || null}, 'property_has_location')
  if (rings.length === 1)
    await emit('geometry', {polygon:rings[0].map(([longitude,latitude]) => ({longitude,latitude}))},
      'parcel_has_geometry', 'parcel')
  if (a.ACREAGE != null && (!Number.isFinite(a.ACREAGE) || a.ACREAGE < 0)) throw Error('Invalid acreage')
  if (a.ACREAGE > 0) await emit('lot', {
    lot_type:a.ACREAGE > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_size_acre:a.ACREAGE, lot_area_sqft:null, lot_length_feet:null, lot_width_feet:null,
    landscaping_features:null, view:null, fencing_type:null, fence_height:null, fence_length:null,
    driveway_material:null, driveway_condition:null, lot_condition_issues:null
  }, 'property_has_lot')
  const party = owner(clean(a.OWNER_NAME))
  if (party) {
    await emit(...party)
    await link(party[0] + '_has_property', party[0], 'property')
  }
  const original_url = url + '?' + Object.entries(expected)
    .map(([key,[v]]) => key + '=' + encodeURIComponent(v).replaceAll('*','%2A')).join('&')
  await emit('file', {name:'Warren County GIS via LutzSurveying, parcel ' + id, original_url}, 'property_has_file')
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
