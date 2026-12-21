const clean = v => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE:'Ave', BOULEVARD:'Blvd', STREET:'St', DRIVE:'Dr', ROAD:'Rd', HIGHWAY:'Hwy',
  COURT:'Ct', WAY:'Way', PLACE:'Pl', LANE:'Ln', CIRCLE:'Cir', TERRACE:'Ter',
  TRAIL:'Trl', PARKWAY:'Pkwy', ALLEY:'Aly', COVE:'Cv', LOOP:'Loop', SQUARE:'Sq',
  ROW:'Row', PASS:'Pass', RUN:'Run', PLAZA:'Plz', PARK:'Park', PATH:'Path',
  WALK:'Walk', GROVE:'Grv', RIDGE:'Rdg', BEND:'Bnd', POINT:'Pt', COMMON:'Cmn',
}
const direction = { EAST:'E', WEST:'W', NORTH:'N', SOUTH:'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw Error('Missing or ambiguous unit')
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(line)
  if (!m || /^9{5,}$/.test(m[1]) || invalid.test(line) || invalid.test(city) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !suffix[m[3]] || !/[A-Z]/.test(m[2]) ||
      /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2]))
    throw Error('Invalid or incomplete property address')
  const inline = unit(m[4]), extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw Error('Ambiguous street direction')
  return {
    street_number:m[1], street_name:street, street_suffix_type:suffix[m[3]],
    street_pre_directional_text:pre, street_post_directional_text:null,
    unit_identifier:inline || extra, route_number:null, city_name:city,
    county_name:'Solano', state_code:'CA', country_code:'US',
    postal_code:zip, plus_four_postal_code:null,
  }
}
const url = 'https://services2.arcgis.com/SCn6czzcqKAFwdGU/arcgis/rest/services/Parcels_Public_Aumentum/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id)
const query = id => ({
  where:["parcelid='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json'],
})
function check(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Expected one complete Solano parcel')
  const {attributes:p, geometry} = data.features[0]
  // lowparceli can identify the lot, not this individual condominium APN.
  if (p.parcelid !== id || p.asmtnum !== id || p.status !== 'AC' || p.p_inactive != null)
    throw Error('Inactive or conflicting parcel')
  for (const link of [p.propurl, p.taxinfo]) {
    if (link && !link.includes('?p=' + id + '&')) throw Error('Parcel URL conflict')
  }
  const line = clean(p.p_address), road = clean(p.siteroad)
  if (p.situs !== 'YS' || !Number.isSafeInteger(p.sitenum) || !road ||
      !line.startsWith(p.sitenum + ' ' + road + ' ') || !Object.hasOwn(p,'unitbldg'))
    throw Error('Missing or conflicting site components')
  const address = site(line, clean(p.sitecity), null, clean(p.unitbldg))
  if ([address.street_pre_directional_text, address.street_name].filter(Boolean).join(' ') !==
      road.replace(/^(EAST|WEST|NORTH|SOUTH) /, (_, d) => direction[d] + ' '))
    throw Error('Conflicting street names')
  return {p, address, geometry}
}
async function acquireParcel({input, params, tools}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || !valid(input.parcel_id) ||
      Object.keys(params ?? {}).length) throw Error('Only a ten-digit parcel_id string is accepted')
  const id = input.parcel_id
  const response = await tools.http.request({url, method:'GET', multiValueQueryString:query(id)})
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  check(response.json(), id)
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
