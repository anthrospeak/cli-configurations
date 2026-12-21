// County of Sonoma, Clerk Recorder Assessor. Parcels Public, CC BY-SA 3.0 US.
const url =
  'https://socogis.sonomacounty.ca.gov/map/rest/services/CRAPublic/ParcelsPublic/FeatureServer/0/query'
const apn = (id) => typeof id === 'string' && /^(?!000-000-000)\d{3}-\d{3}-\d{3}$/.test(id)
const query = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNKNOWN|NOT ASSIGNED|NO (?:SITUS|ADDRESS|STREET)|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|PENDING|VARIOUS|MULTIPLE|N A|NA|TBA|TBD|TEST|BOX|WITHHELD|VACANT|TEMPORARY|REDACTED|PLACEHOLDER|UNDETERMINED|NOT APPLICABLE|UNDEFINED|MISSING|NO NAME|NOT PROVIDED|NOT FOUND|INVALID|UNK|NOT AVAILABLE|X{2,})\b/
const suffixes =
  'St Ave Blvd Ct Dr Ln Pl Rd Hwy Way Cir Aly Ter Trl Pkwy Loop Sq Cv Plz Park Walk Path Grv Rdg Row Run Pass Cmn Pt Ext Xing Vis'.split(
    ' ',
  )
function parcel(data, id) {
  if (
    !apn(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected exactly one Sonoma APN')
  const p = data.features[0].attributes
  if (p.APN !== id || p.Asmt !== id.replace(/-/g, '') + '000' || p.AsmtStatus !== 'A' || p.IsRestricted !== 0)
    throw Error('Conflicting, inactive or restricted parcel')
  const number = clean(p.SitusStreetNo),
    dir = clean(p.SitusDirection),
    street = clean(p.SitusStreetName),
    suffix = clean(p.SitusStreetType),
    unit = clean(p.SitusUnitNumber)
  const formatted = clean(p.SitusFormatted1),
    locality = /^([A-Z][A-Z '-]+)\*? CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(clean(p.SitusFormatted2))
  const expected = [number, dir, street, suffix, unit ? '#' + unit : ''].filter(Boolean).join(' ')
  const type = suffixes.find((t) => t.toUpperCase() === suffix)
  if (
    !Object.hasOwn(p, 'SitusUnitNumber') ||
    !locality ||
    !clean(p.SitusCity) ||
    invalid.test(clean(p.SitusCity)) ||
    invalid.test(locality[1]) ||
    invalid.test(formatted) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(UNIT|APT|BLDG|STE|LOT|SPACE)\b/.test(street) ||
    (dir && !/^(?:[NSEW]|[NS][EW])$/.test(dir)) ||
    (suffix && !type) ||
    formatted !== expected ||
    (unit && (!/^#?[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^#?0+$/.test(unit)))
  )
    throw Error('Missing or conflicting Sonoma property situs')
  const address = {
    street_number: number,
    street_name: street,
    street_suffix_type: type || null,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit.replace(/^#/, '') || null,
    city_name: locality[1] === 'UNINCORP COUNTY' ? null : locality[1],
    state_code: 'CA',
    country_code: 'US',
    county_name: 'Sonoma',
    postal_code: locality[2] || null,
    plus_four_postal_code: locality[3] || null,
  }
  return { p, address }
}
async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !apn(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id in NNN-NNN-NNN format')
  const id = input.parcel_id
  const response = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (response.status !== 200) throw Error('Sonoma assessor HTTP ' + response.status)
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
