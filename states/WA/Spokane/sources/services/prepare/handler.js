const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw Error('Invalid Spokane parcel')
  return id
}
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw Error('Invalid site fields')
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    /\b(?:BLDG|LOT|UNDETERMINED|ADDRESS UNKNOWN|NOT ASSIGNED|NO STREET|UNADDRESSED|UNDEFINED)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^99\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw Error('Missing or ambiguous Spokane site')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Spokane',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id as text is accepted')
  return validId(input.parcel_id.replace(/^063-/, ''))
}
// WaTech Current Parcels. COUNTY_NM uses the coded domain 63 = Spokane.
const url =
  'https://services.arcgis.com/jsIt88o09Q0r1j8h/ArcGIS/rest/services/Current_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["FIPS_NR='063' AND PARCEL_ID_NR='063-" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (
    !['SITUS_ADDRESS', 'SITUS_CITY_NM', 'SITUS_ZIP_NR', 'SUB_ADDRESS'].every(
      (k) => Object.hasOwn(a, k),
    ) ||
    a.FIPS_NR !== '063' ||
    a.COUNTY_NM !== '63' ||
    a.PARCEL_ID_NR !== '063-' + id ||
    a.ORIG_PARCEL_ID !== id ||
    (a.DATA_LINK &&
      a.DATA_LINK !==
        'https://cp.spokanecounty.org/SCOUT/propertyinformation/Summary.aspx?PID=' +
          id)
  )
    throw Error('Conflicting Spokane identifiers')
  return site(a.SITUS_ADDRESS, a.SITUS_CITY_NM, a.SITUS_ZIP_NR, a.SUB_ADDRESS)
}
function record(data, id) {
  validId(id)
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or ambiguous parcel')
  const a = data.features[0].attributes
  const site = parcel(a, id)
  // Distinct polygons can repeat one parcel. Require agreement on every parcel field.
  const ids = new Set(),
    shapes = new Set()
  for (const feature of data.features) {
    const row = feature.attributes
    const keys = [
      'FIPS_NR',
      'COUNTY_NM',
      'PARCEL_ID_NR',
      'ORIG_PARCEL_ID',
      'SITUS_ADDRESS',
      'SUB_ADDRESS',
      'SITUS_CITY_NM',
      'SITUS_ZIP_NR',
      'LANDUSE_CD',
      'ORIG_LANDUSE_CD',
      'VALUE_LAND',
      'VALUE_BLDG',
      'DATA_LINK',
    ]
    if (
      keys.some((k) => row[k] !== a[k]) ||
      !Number.isInteger(row.OBJECTID) ||
      ids.has(row.OBJECTID)
    )
      throw Error('Conflicting or repeated parcel feature')
    ids.add(row.OBJECTID)
    const shape = JSON.stringify(feature.geometry?.rings)
    if (!shape || shapes.has(shape))
      throw Error('Missing or duplicated parcel geometry')
    shapes.add(shape)
  }
  return { a, site }
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
  record(r.json(), id)
  await tools.capture.save('account', r)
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
