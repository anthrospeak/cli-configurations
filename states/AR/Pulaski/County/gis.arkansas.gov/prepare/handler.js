const layer =
  'https://gis.arkansas.gov/arcgis/rest/services/FEATURESERVICES/Planning_Cadastre/FeatureServer/6/query'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^\d{2}[A-Z0-9]-\d{3}\.\d{2}-\d{3}\.\d{2}$/.test(id)
function query(id) {
  return {
    where: ["county='Pulaski' AND parcelid='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing or nonunique Arkansas parcel')
  const a = data.features[0].attributes
  if (
    !valid(id) ||
    a.parcelid !== id ||
    a.county !== 'Pulaski' ||
    a.countyfips !== '119' ||
    a.countyid !== '119-' + id
  )
    throw Error('Pulaski parcel identity conflict')
  const street = [a.adrnum, a.predir, a.pstrnam, a.pstrtype, a.psufdir]
    .map(tidy)
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  const label = tidy(a.adrlabel).toUpperCase()
  if (
    !Number.isSafeInteger(a.adrnum) ||
    a.adrnum < 1 ||
    !tidy(a.pstrnam) ||
    /\b(?:NULL|NONE|UNKNOWN|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      label,
    ) ||
    /\b(?:UNIT|STE|APT|SUITE|BLDG)\b|#/.test(tidy(a.pstrnam)) ||
    (label !== street &&
      !(
        label.startsWith(street + ' ') &&
        /^(?:#\s*|(?:UNIT|STE|APT|SUITE)\s+#?)[A-Z0-9-]+$/.test(label.slice(street.length + 1))
      ))
  )
    throw Error('Missing or conflicting CAMP address')
  return a
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 1 ||
    !valid(input?.parcel_id)
  )
    throw Error('Expected only parcel_id')
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('Arkansas GIS HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
  await tools.capture.save('parcel', response)
}
