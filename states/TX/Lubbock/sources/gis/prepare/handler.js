// Lubbock Central Appraisal District, public Parcels layer 129.
const url = 'https://gis.lubbockcad.org/arcgis/rest/services/LubbockCADWebService/MapServer/129/query'
const valid = (id) => typeof id === 'string' && /^R[1-9]\d{0,7}$/.test(id)
const query = (id) => ({
  where: ["PROP_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.PROP_ID !== id ||
    a.QuickRefID !== id
  )
    throw Error('Missing, ambiguous or conflicting Lubbock parcel')
  // Reconcile the full situs (including unit) against every dedicated field.
  const full = /^(.+), ([A-Z][A-Z '-]+), TX (79\d{3}(?:-\d{4})?)$/.exec(clean(a.Situs))
  if (!full || !clean(a.SitusSNo) || !clean(a.SitusSNm)) throw Error('Missing property situs')
  const [, street, city, zip] = full
  const line = [a.SitusSNo, a.SitusPrDir, a.SitusSNm, a.SitusSTp, a.SitusPoDir]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const address = site(street, city, zip, a.SitusApt)
  const parts = site(line, city, zip, a.SitusApt)
  if (JSON.stringify(address) !== JSON.stringify(parts)) throw Error('Situs fields disagree')
  if (
    /\bCONDO(?:S|MINIUMS?)?\b/.test(clean(a.Legal)) &&
    (!address.unit_identifier ||
      [...clean(a.Legal).matchAll(/\bUNIT #?([A-Z0-9-]+)/g)].some(
        (m) => m[1] !== address.unit_identifier,
      ))
  )
    throw Error('Unresolved condo unit')
  return { a, address }
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:NONE|UNK|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|INVALID|VACANT|UNDEVELOPED|UNDETERMINED|TBD|TBA|TEST|PENDING|NULL|REDACTED|CONFIDENTIAL|MISSING|VARIOUS|MULTIPLE|UNLISTED|UNLOCATED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO (?:NAME|SITE|ADDRESS|STREET)|NA|N A|X+)\b/
function site(line, city, zip, separate = '') {
  const text = clean(line).replace(/\.(?= |$)/g, '')
  const marker = /(?:^|,? )(?:# ?|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(text)?.[1]
  const other = clean(separate)
  const unit = /^(?:# ?|(?:UNIT|APT|STE|SUITE) #?)?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(other)?.[1]
  if (
    (other && !unit) ||
    (inline && unit && inline !== unit) ||
    /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit || inline)
  )
    throw Error('Invalid or conflicting unit')
  const street = text.replace(marker, '')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (ST|AVE|DR|RD|PL|LN|CT|CIR|BLVD|PKWY|TRL|WAY|HWY|LOOP|TER|CV|PASS|RUN|SQ))?(?: ([NS][EW]?|[EW]))?$/.exec(
      street,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    [text, other, city].some((v) => placeholder.test(v.replaceAll('.', ''))) ||
    !/[A-Z]/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^79\d{3}(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid property address')
  const [, number, pre, name, type, post] = m
  const route = /^(?:CR|COUNTY ROAD|FM|US HWY|HWY|STATE HIGHWAY|SL|LOOP) ([1-9]\d*[A-Z]?)$/.exec(name)
  const avenue = /^(?:AVENUE|AVE) [A-Z]{1,2}$/.test(name)
  if (
    (!type && !route && !avenue) ||
    (!avenue &&
      /\b(?:UNIT|STE|SUITE|LOT|BLDG|APT|BOX|[NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST|ST|AVE|RD|DR|PL)\b/.test(
        name,
      ))
  )
    throw Error('Ambiguous street')
  return {
    street_number: number,
    street_pre_directional_text: pre?.length > 2 ? pre[0] : pre || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || inline || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: route?.[1] || null,
    state_code: 'TX',
    country_code: 'US',
    county_name: 'Lubbock',
  }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !valid(input?.parcel_id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Lubbock parcel_id is accepted')
  const id = input.parcel_id
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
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
