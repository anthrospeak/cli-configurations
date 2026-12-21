const url = 'https://gisservices.oakgov.com/arcgis/rest/services/Enterprise/EnterpriseOpenParcelDataMapService/MapServer/1/query'
const valid = id => typeof id === 'string' && /^(?!0{10}$|9{10}$)\d{10}$/.test(id)
function query(id) {
  return { where: ["PIN='" + id + "'"], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

const clean = s => typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : ''
const placeholder = /\b(?:UNKNOWN|UNK|TBD|TBA|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDEFINED|UNDETERMINED|NONE|NULL|NA|N\/A|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NOT PROVIDED|NO NAME|NO STREET|VACANT|PENDING|ADDRESS|SITUS|PLACEHOLDER|MULTIPLE|VARIOUS|TEST|REDACTED|WITHHELD|P ?O BOX)\b/
function site(a) {
  const city = clean(a.SITECITY)
  const line = clean(a.SITEADDRESS)
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || placeholder.test(city) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|BOX|FLOOR|RM)\b/.test(m[2]) || /^0+$/.test(m[3]) ||
      clean(a.SITESTATE) !== 'MI' || typeof a.SITEZIP5 !== 'string' || !/^48\d{3}$/.test(a.SITEZIP5))
    throw Error('Missing, placeholder or ambiguous Oakland site address')
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const suffix = 'St Ave Rd Dr Ct Blvd Ln Cir Way Trl Pkwy Pl Hwy Ter Sq Loop Cv Path Run Park Walk Trce Grv Crk Gln Cmn Hts Holw Lk Lks Pt Rdg Row Xing Mews Aly Bnd Ct Plz Vw'.split(' ')
    .find(x => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const street = parts.join(' ')
  if (!/[A-Z]/.test(street) || parts.some(p => dir.test(p)) ||
      /\b\d+\b/.test(street) && !/^\d+ MILE$/.test(street) || (!suffix && /\d$/.test(street)))
    throw Error('Ambiguous site street or unit')
  const municipality = /^(?:CITY|VILLAGE|(?:CHARTER )?TOWNSHIP) OF ([A-Z][A-Z '-]+)$/.exec(clean(a.CVTTAXDESCRIPTION))
  return {
    country_code: 'US', county_name: 'Oakland', state_code: clean(a.SITESTATE),
    city_name: city, postal_code: a.SITEZIP5, plus_four_postal_code: null,
    ...(municipality && !placeholder.test(municipality[1]) && { municipality_name: municipality[1] }),
    street_number: m[1], street_pre_directional_text: pre, street_name: street,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null,
  }
}

function parcel(data, id) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || a?.PIN !== id || a.KEYPIN !== id)
    throw Error('Expected one complete Oakland parcel matching PIN and KEYPIN')
  const address = site(a)
  const rings = feature.geometry?.rings
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(rings) || rings.length !== 1 || !Array.isArray(rings[0]) || rings[0].length < 4 ||
      rings[0].some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
        p[0] < -83.9 || p[0] > -83 || p[1] < 42.4 || p[1] > 43.0) ||
      rings[0][0].join() !== rings[0].at(-1).join() || new Set(rings[0].map(p => p.join())).size < 3)
    throw Error('Expected one closed Oakland parcel ring in WGS84')
  for (const k of ['NUM_BEDS', 'NUM_BATHS', 'LIVING_AREA_SQFT']) {
    if (a[k] != null && (!Number.isSafeInteger(a[k]) || a[k] < 0)) throw Error('Invalid ' + k)
  }
  if (a.NUM_BEDS > 1000 || !Number.isFinite(a['Shape.area']) || a['Shape.area'] < 1)
    throw Error('Unexpected bedroom count or parcel area')
  if (/^[1-6]02$/.test(a.CLASSCODE) && (a.LIVING_AREA_SQFT || a.NUM_BEDS || a.NUM_BATHS))
    throw Error('Vacant classification conflicts with building data')
  return { a, address, ring: rings[0] }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params ?? {}).length || !valid(input.parcel_id))
    throw Error('Only a ten-digit Oakland parcel_id string is accepted')
  const response = await tools.http.request({
    url, method: 'GET', multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('Oakland GIS HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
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
