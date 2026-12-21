const endpoint =
  'https://gis.yolocounty.gov/ext/rest/services/Public/Parcels_Public/FeatureServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9}|9{9})\d{9}$/.test(id))
    throw Error('Expected nine-digit fee parcel')
  return {
    where: ["Name='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
const text = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Expected one complete Yolo parcel in WGS84')
  const feature = data.features[0],
    r = feature.attributes
  if (
    r.Name !== id ||
    !/^\d{12}$/.test(r.Roll_Asmt) ||
    !r.Roll_Asmt.startsWith(id) ||
    (text(r.MPTS_ASMT_NUMBER) && r.MPTS_ASMT_NUMBER !== r.Roll_Asmt)
  )
    throw Error('Conflicting fee parcel or assessment')
  return feature
}
function site(r) {
  const [number, dir, name, type, unit, city, zip] = [
    r.Situs_StreetNum,
    r.Situs_StreetDirection,
    r.Situs_Street,
    r.Situs_StreetType,
    r.Situs_SpaceApt,
    r.CITY,
    r.ZIP,
  ].map(text)
  const route = /^(?:CR|HWY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    (dir && !/^(N|S|E|W|NW|NE|SE|SW)$/.test(dir)) ||
    !/^[0-9A-Z][0-9A-Z '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ |\b(?:ST|RD|DR|AVE|LN|PL|CT) \d/.test(name) ||
    /\b(N|E|S|W|NE|NW|SE|SW|APT|STE|SUITE|BLDG|UNIT|PO BOX|BOX|SEC|SPACE|LOT)\b/.test(name) ||
    (type &&
      !/^(?:AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|SQ|ALY|PLZ|PARK|PASS|RUN|ROW)$/.test(
        type,
      )) ||
    (!type &&
      !route &&
      !/^[A-Z][A-Z '.-]+ (?:PARK|WAY|LOOP|PLAZA|CIRCLE|DRIVE|LANE|ROAD|COURT|STREET)$/.test(
        name,
      )) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^(?:0+|\d+-\d+)$/.test(unit))) ||
    !/^[A-Z][A-Z '.-]+$/.test(city) ||
    !/^95\d{3}$/.test(zip) ||
    [name, city, unit].some((s) =>
      /\b(UNINCORPORATED|YOLO COUNTY|NO ADDRESS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO SITUS|NO STREET|NO CITY|UNKNOWN|UNK|NONE|NULL|NA|VACANT|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|MULTIPLE|VARIOUS|TBD|TEST|X+)\b/.test(
        s,
      ),
    ) ||
    text(r.Situs_Address) !== [number, dir, name, type, unit].filter(Boolean).join(' ')
  )
    throw Error('Missing or inconsistent Yolo situs or unit')
  return {
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: route?.[1] || null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    state_code: 'CA',
    county_name: 'Yolo',
    country_code: 'US',
  }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected parcel_id only')
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (res.status !== 200) throw Error('Yolo GIS HTTP ' + res.status)
  site(parcel(res.json(), input.parcel_id).attributes)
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
