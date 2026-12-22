const url =
  'https://services2.arcgis.com/GQhSReJEO6f7tsvy/ArcGIS/rest/services/Parcels/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^(?!00000000)\d{8}$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function query(id) {
  return {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    f: ['json'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
  }
}
function address(p) {
  const number = clean(p.SITUSNUMBER),
    street = clean(p.SITUSTREET)
  const direction = clean(p.SITUSDIRECTION),
    type = clean(p.SITUSTYPE)
  const unit = clean(p.SITUSUNIT),
    zip = clean(p.SITUSZIP)
  const postal = /^(9[0-6]\d{3})(?:-(\d{4}))?$/.exec(zip)
  const bad =
    /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|VACANT|UNAVAILABLE|INVALID|NA|N A|REDACTED|WITHHELD|MULTIPLE|VARIOUS|PLACEHOLDER|NOT ASSIGNED|NOT AVAILABLE|NO (?:STREET|SITUS|ADDRESS)|TEST|BOX|APT|SPACE|LOT|BLDG|STE|SUITE|UNIT|X+)\b/
  const suffix =
    { AV: 'Ave', BL: 'Blvd', WY: 'Way', CI: 'Cir', HY: 'Hwy', PK: 'Pkwy' }[type] ??
    'Ave Blvd St Dr Rd Hwy Ct Way Pl Ln Cir Ter Trl Pkwy Aly Cv Loop Sq Row Pass Run Plz Park Path'
      .split(' ')
      .find((x) => x.toUpperCase() === type)
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    bad.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(street) ||
    !suffix ||
    (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (zip && !postal) ||
    !Object.hasOwn(p, 'SITUSUNIT')
  )
    throw Error('Missing or ambiguous San Joaquin parcel situs')
  // SITUSCITY contains opaque locality codes. FULL_ADDRESS is a mailing address.
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix,
    street_pre_directional_text: direction || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: null,
    county_name: 'San Joaquin',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}
function check(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Expected one complete San Joaquin parcel')
  const { attributes: p, centroid, geometry } = data.features[0]
  if (
    p.APN !== id ||
    p.MPTS_FEEPARCEL !== id + '0000' ||
    p.MPTS_ASMT_NUMBER !== id + '0000' ||
    p.LINK !== id.slice(0, 6) + '0' + id.slice(6) ||
    p.RETIRE_CODE !== 0 ||
    clean(p.PROP_RETIRE_DATE)
  )
    throw Error('Conflicting identifiers or retired parcel')
  if (p.USECODE && p.USECODE_1 && p.USECODE !== p.USECODE_1) throw Error('Conflicting land uses')
  return { p, site: address(p), centroid, geometry }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only the eight-digit APN as parcel_id')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  check(response.json(), input.parcel_id)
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
