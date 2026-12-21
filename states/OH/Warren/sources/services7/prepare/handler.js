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
    throw Error('Missing, ambiguous or conflicting Warren GIS situs')
  return {
    street_number:number, street_pre_directional_text:pre || null, street_name:street,
    street_suffix_type:suffixes[type], street_post_directional_text:null, route_number:null,
    unit_identifier:unit?.[1] || null, city_name:city[1], municipality_name:municipality || null,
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
    throw Error('Expected one complete matching Warren County parcel')
  const {geometry, centroid} = feature
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !inside(centroid?.x, centroid?.y) || !geometry?.rings?.length ||
      geometry.rings.some(r => r.length < 4 || JSON.stringify(r[0]) !== JSON.stringify(r.at(-1)) ||
        r.some(([x,y]) => !inside(x,y))))
    throw Error('Missing or invalid Warren GIS geometry')
  return {a, address:situs(a), centroid, rings:geometry.rings}
}

async function acquireParcel({input, params, tools}) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only an eleven-digit Warren parcel_id string')
  const response = await tools.http.request({url, method:'GET', multiValueQueryString:query(id)})
  if (response.status !== 200) throw Error('Warren GIS HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
