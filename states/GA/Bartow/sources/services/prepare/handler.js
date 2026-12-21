// Bartow County GIS, May 2023 Existing Land Use snapshot (CurrentLandUse).
const url =
  'https://services.arcgis.com/0tQ9yX5b2VG5RHei/arcgis/rest/services/ExistingLandUse/FeatureServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) =>
  typeof id === 'string' && /^[A-Z0-9]{4,6}-[A-Z0-9]{4,5}-[A-Z0-9]{3,6}$/.test(id) && !/^[0-]+$/.test(id)
const placeholder =
  /\b(?:TBD|TBA|T\.B\.D|UNKNOWN|UNK|UNNAMED|UNDEFINED|UNDISCLOSED|UNDETERMINED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNLISTED|VACANT|NULL|NONE|MULTIPLE|VARIOUS|PENDING|NA|N A|NO NAME|NO STREET|NO ADDRESS|NOT (?:APPLICABLE|ASSIGNED|AVAILABLE|PROVIDED|DISCLOSED|KNOWN)|X+|NONAME|REDACTED)\b/

function unitOK(s) {
  return !s || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(s) && !/^0+$/.test(s) && !placeholder.test(s))
}
const parcelQuery = (id) => ({
  where: ["PARCELID='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Missing or incomplete Bartow parcel')
  const row = data.features[0],
    a = row.attributes,
    rings = row.geometry?.rings
  // Accessory rows may repeat an identical parcel. Do not merge conflicting building facts.
  for (const other of data.features) {
    if (
      other.attributes?.PARCELID !== id ||
      clean(other.attributes.PARCEL_NO) !== id ||
      (clean(other.attributes.PARCEL_NO_1) && clean(other.attributes.PARCEL_NO_1) !== id) ||
      !Number.isSafeInteger(other.attributes.REALKEY) ||
      other.attributes.REALKEY <= 0 ||
      (other.attributes.REALKEY_1 != null && other.attributes.REALKEY_1 !== other.attributes.REALKEY) ||
      other.attributes.STATUS !== 1 ||
      other.attributes.NO_RELEASE !== 0 ||
      !a ||
      JSON.stringify(other.geometry) !== JSON.stringify(row.geometry) ||
      Object.keys(a).some(
        (k) => !['OBJECTID', 'AccessoryArea'].includes(k) && a[k] !== other.attributes[k],
      )
    )
      throw Error('Conflicting Bartow parcel records')
  }
  if (
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      ([x, y]) =>
        !(Number.isFinite(x) && Number.isFinite(y) && x > -85.2 && x < -84.5 && y > 34 && y < 34.5),
    ) ||
    rings[0][0].join() !== rings[0].at(-1).join()
  )
    throw Error('Expected a closed Bartow parcel polygon')
  const number = a.HOUSE_NO,
    street = clean(a.STREET_NAM),
    unit = clean(a.UNIT),
    zip = clean(a.Property_Zip)
  if (
    !Number.isInteger(number) ||
    number <= 0 ||
    !Object.hasOwn(a, 'UNIT') ||
    typeof a.STREET_NAM !== 'string' ||
    (a.UNIT != null && typeof a.UNIT !== 'string') ||
    !unitOK(unit) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    placeholder.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|PO BOX|P O BOX|TRLR)\b/.test(street) ||
    (zip && !/^30\d{3}(?:\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid property street, unit or ZIP')
  return { a, number, street, unit, zip, ring: rings[0] }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Bartow parcel_id string')
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: parcelQuery(id) })
  if (r.status !== 200) throw Error('Bartow land use HTTP ' + r.status)
  parcel(r.json(), id)
  await tools.capture.save('parcel', r)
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
