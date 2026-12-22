const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|NO SITUS|NO LOCATION|TO BE DETERMINED|INVALID|WITHHELD|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/

const endpoint =
  'https://services6.arcgis.com/rHMUPKWdiOvdGXkw/arcgis/rest/services/Assessor_Parcels/FeatureServer/207/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!00-000-000|99-999-999)\d{2}-\d{3}-\d{3}$/.test(id))
    throw Error('Expected a Sutter APN string')
  return {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    outSR: ['4326'],
    returnGeometry: ['true'],
    f: ['json'],
  }
}
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one Sutter APN')
  const { attributes: a, geometry } = data.features[0]
  if (
    a.APN !== id ||
    a.PIN_FORMATTED !== '0' + a.APN + '-000' ||
    a.PIN !== a.PIN_FORMATTED.replaceAll('-', '')
  )
    throw Error('Conflicting APN or PIN')
  const number = clean(a.SitusNumber),
    extension = clean(a.SitusNumberSuffix),
    pre = clean(a.SitusStreetPredirectional)
  const name = clean(a.SitusStreetName),
    type = clean(a.SitusStreetType),
    city = clean(a.SitusCityName),
    zip = clean(a.SitusZipCode)
  const unit = clean(a.SitusUnitNumber).replace(/^(?:(?:UNIT|STE|SUITE|APT|SPACE|SPC) |# ?)/, '')
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing Aly Plz Cv'
    .split(' ')
    .find((x) => x.toUpperCase() === type)
  if (
    !/^[1-9]\d{0,4}$/.test(number) ||
    number === '99999' ||
    (extension && !/^[A-Z]$/.test(extension)) ||
    (pre && !/^(N|S|W|E|NE|NW|SE|SW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /\b(?:BOX|APT|UNIT|STE|SUITE|BLDG|LOT|SPACE|SPC|PARCEL)\b/.test(name) ||
    (!suffix && (type || !/^(?:STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name))) ||
    (clean(a.SitusUnitNumber) && !unit) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) ||
        /^(?:0+|APT|UNIT|STE|SUITE|BLDG|LOT|SPACE|SPC)$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^95\d{3}(?:-\d{4})?$/.test(zip)) ||
    [name, city, unit].some((v) => invalid.test(v))
  )
    throw Error('Invalid situs components')
  const site = {
    street_number: number + extension,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Sutter',
    state_code: 'CA',
    country_code: 'US',
    route_number: null,
  }
  if (a.AssessedAcreage != null && (!Number.isFinite(a.AssessedAcreage) || a.AssessedAcreage < 0))
    throw Error('Invalid assessed acreage')
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Expected WGS84 boundary')
  const rings = geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw Error('Missing parcel polygon')
  const polygon = rings.map((ring) => {
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw Error('Open boundary')
    return ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 38.72 ||
        latitude > 39.32 ||
        longitude < -121.96 ||
        longitude > -121.37
      )
        throw Error('Invalid boundary')
      return { longitude, latitude }
    })
  })

  return { a, site, polygon }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (res.status !== 200) throw Error('Sutter County GIS HTTP ' + res.status)
  check(res.json(), id)
  await tools.capture.save('parcel', res)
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
