const url =
  'https://services1.arcgis.com/AaPyNbrJpNGryRqh/arcgis/rest/services/WeeklyUpdate_WinGapParcels/FeatureServer/0/query'
const clean = (x) => x?.trim().replace(/\s+/g, ' ') || null
function parcelId(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw Error('Expected Coweta ParcelNumber with original spacing')
  return id
}
function record(body, id) {
  if (
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length !== 1
  )
    throw Error('Expected one complete parcel')
  const { attributes: a, geometry } = body.features[0]
  if (a.ParcelNumber !== parcelId(id) || a.PID !== id)
    throw Error('Parcel identity conflict')
  const name = clean(a.StreetName),
    direction = clean(a.StreetDirection),
    unit = clean(a.Unit),
    suffix = clean(a.StreetType)
  if (
    !Number.isSafeInteger(a.HouseNumber) ||
    a.HouseNumber <= 0 ||
    /^(?:99999|999999)$/.test(String(a.HouseNumber)) ||
    !name ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|TBD|NONE|NULL|NA|UNASSIGNED|UNNAMED|REDACTED|VACANT|EXEMPT|WITHHELD|NO ADDRESS|PO BOX|P O BOX|APT|UNIT|STE|N|E|S|W|NE|SE|SW|NW)\b/.test(
      name,
    ) ||
    (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (unit &&
      (!/^[A-Z0-9-]+$/.test(unit) ||
        /^(?:0+|TBD|UNK|NONE|NULL|NA|-+)$/.test(unit))) ||
    (suffix && !/^[A-Z]{2,6}$/.test(suffix))
  )
    throw Error('Unsupported or missing Coweta situs')
  if (
    body.spatialReference?.wkid !== 4326 ||
    body.geometryType !== 'esriGeometryPolygon' ||
    !geometry?.rings?.length
  )
    throw Error('Expected WGS84 parcel geometry')
  for (const ring of geometry.rings) {
    if (
      ring.length < 4 ||
      ring.some(([x, y]) => !(x > -86 && x < -84 && y > 33 && y < 34)) ||
      ring[0].join() !== ring[ring.length - 1].join()
    )
      throw Error('Invalid parcel ring')
  }
  return {
    a,
    rings: geometry.rings,
    address: {
      country_code: 'US',
      state_code: 'GA',
      county_name: 'Coweta',
      // City and Zip belong to the owner's mailing address.
      city_name: null,
      postal_code: null,
      plus_four_postal_code: null,
      street_number: String(a.HouseNumber),
      street_name: name,
      street_pre_directional_text: direction,
      street_post_directional_text: null,
      street_suffix_type: suffix
        ? suffix[0] + suffix.slice(1).toLowerCase()
        : null,
      unit_identifier: unit,
      route_number: null,
    },
  }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only parcel_id')
  const id = parcelId(input.parcel_id)
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: ["ParcelNumber='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Coweta GIS HTTP ' + response.status)
  record(response.json(), id)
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
