const endpoint =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
}
function address(street, city, state, zip, unit = '') {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    !city ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw Error('Ambiguous or incomplete address')
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: clean(unit).replace(/^#/, '') || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function readParcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one unambiguous Gaston parcel')
  const p = data.features[0].attributes
  if (
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    !p.AKPAR ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw Error('Parcel or situs conflict')
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}

const fields =
  'PIN,AKPAR,PID,WHOLE_ADDRESS,PHYSSTRADD,POSTAL,STATE,ZIP,PLAT_BOOK,PLAT_PAGE,LEGDESC_1'
async function parcel(input, tools) {
  const ids = [
    input.parcel_id,
    input.source_identifier,
    input.parcel?.parcel_identifier,
    input.request_identifier,
  ].filter((x) => x != null)
  // The NC OneMap CSV also encodes the PIN in its serialized where clause.
  let query = input.multiValueQueryString
  if (typeof query === 'string' && query.trim()) query = JSON.parse(query)
  if (query?.where) {
    const rows = query.where
    const m =
      Array.isArray(rows) &&
      rows.length === 1 &&
      /^cntyname='Gaston' AND parno='(\d{4}-\d{2}-\d{4})'$/i.exec(rows[0])
    if (!m) throw Error('Unexpected parcel seed filter')
    ids.push(m[1])
  }
  const id = ids[0]
  if (
    typeof id !== 'string' ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    ids.some((x) => x !== id) ||
    (input.county && clean(input.county) !== 'GASTON')
  )
    throw Error('Expected consistent Gaston PIN strings')
  const response = await tools.http.get(
    endpoint +
      '?where=' +
      encodeURIComponent("PIN='" + id + "'") +
      '&outFields=' +
      fields +
      '&returnGeometry=false&f=json',
  )
  if (response.status !== 200) throw Error('Parcel query HTTP ' + response.status)
  const { p, situs } = readParcel(response.json(), id)
  if (input.parcel_number != null && input.parcel_number !== p.AKPAR)
    throw Error('County parcel number mismatch')
  if (input.situs != null && clean(input.situs) !== clean(p.PHYSSTRADD))
    throw Error('Situs mismatch')
  if (
    input.normalized_address &&
    Object.entries(input.normalized_address).some(
      ([key, value]) => value != null && clean(value) !== clean(situs[key]),
    )
  )
    throw Error('Seed address conflict')
  await tools.capture.save('parcel', response)
  return { p, situs }
}
// Select the legal notice and the address continuation of its repeat publication.
// Regions are [one-based scan page, left, top, right, bottom] in source pixels.
export async function fetch({ input, tools }) {
  const path = input.minutes_path
  if (!/^\d{4}\/Minutes\/[A-Za-z0-9 _.-]+\.pdf$/i.test(path))
    throw Error('Expected a Dallas board minutes PDF')
  const regions = [input.notice_region, input.repeat_region]
  for (const region of regions) {
    if (
      !Array.isArray(region) ||
      region.length !== 5 ||
      region.some((x) => !Number.isInteger(x) || x < 0 || x > 20000) ||
      region[0] < 1
    )
      throw Error('Missing newspaper region')
  }
  await parcel(input, tools)
  const url =
    'https://webgen1files1.revize.com/dallasnc/Documents/Government/Board%20Agendas%20and%20Minutes/' +
    path.replace(/ /g, '%20')
  const response = await tools.http.get(url)
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing municipal exhibit http ' + response.status)
  await tools.capture.save('minutes-' + regions.flat().join('-'), response)
}
