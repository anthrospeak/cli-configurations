const layer =
  'https://utility.arcgis.com/usrsvcs/servers/9b9c9fd45bdc4c39a2bd518da39d1e1c/rest/services/InformationKiosk/MapServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{11}$/.test(id))
    throw Error('Expected a compact Seminole parcel number')
  return {
    where: ["ParcelNumber='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
const missing =
  /^(?:N\/?A|NOT (?:APPLICABLE|AVAILABLE|ASSIGNED)|X+|0+|NO (?:ADDRESS|NAME|STREET|SITUS)(?: ASSIGNED)?|NONE|NULL|TBD|UNK|UNNAMED|PRIVATE|VACANT|COUNTY)$|\b(?:REDACTED|EXEMPT|CONFIDENTIAL|UNKNOWN|WITHHELD|UNASSIGNED)\b/
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (
    a.ParcelNumber !== id ||
    a.ParcelFormat !== id.replace(/^(..)(..)(..)(...)(....)(....)$/, '$1-$2-$3-$4-$5-$6') ||
    (a.ParcelWithURL && !a.ParcelWithURL.endsWith('?PID=' + id))
  )
    throw Error('Conflicting parcel identifiers')
  const [number, dir, name, suffix, unit] = [a.PadNum, a.PadDir, a.PadName, a.PadStreet, a.Address2].map(
    upper,
  )
  const street = [number, dir, name, suffix].filter(Boolean).join(' ')
  const prefix = street + (unit ? ' #' + unit : '') + ' '
  const full = upper(a.PropertyAddress)
  const locality = full.slice(prefix.length).match(/^([A-Z][A-Z .'-]*) FL (3[234]\d{3})$/)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^([NS]?[EW]?|[NS])$/.test(dir) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE)\b|#/.test(name) ||
    (suffix && (!/^[A-Z]{2,6}$/.test(suffix) || missing.test(suffix))) ||
    (unit && (!/^[A-Z0-9-]+$/.test(unit) || missing.test(unit))) ||
    street !== upper(a.Address) ||
    !full.startsWith(prefix) ||
    !locality ||
    missing.test(locality[1]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(locality[1]) ||
    locality[2] !== String(a.Zip)
  )
    throw Error('Missing, ambiguous or conflicting property address')
  const address = {
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: locality[1],
    state_code: 'FL',
    postal_code: locality[2],
    plus_four_postal_code: null,
    county_name: 'Seminole',
    country_code: 'US',
    route_number: null,
  }
  return { a, address }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({ url: layer, method: 'GET', multiValueQueryString: query(id) })
  if (response.status !== 200) throw Error('Seminole GIS HTTP ' + response.status)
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
