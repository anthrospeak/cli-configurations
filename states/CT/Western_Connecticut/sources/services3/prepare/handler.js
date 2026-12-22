const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing =
  /\b(?:ADDRESS|UNASSIGNED|UNNAMED|UNK|UNKNOWN|UNAVAILABLE|UNDEFINED|UNDETERMINED|NO NAME|NO SITUS|NO STREET|PENDING|NOT ASSIGNED|NOT AVAILABLE|MULTIPLE|VARIOUS|VACANT|NONE|NULL|REDACTED|SUPPRESSED|TBD|TBA|TEST|N\/?A|P ?O BOX|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes =
  'Aly Ave Bch Blvd Brk Cir Cmn Ct Cv Dr Ext Grn Hbr Hl Hts Hwy Ln Loop Mall Mdw Mews Park Path Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Tpke Trl Walk Way Xing'.split(
    ' ',
  )
function site(line, municipality, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9' -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /^9{4,}$/.test(m[1]) ||
    (m[3] && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(m[3]))
  )
    throw Error('Invalid situs or unit')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      DRIVE: 'Dr',
      STREET: 'St',
      LANE: 'Ln',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      BOULEVARD: 'Blvd',
      PLACE: 'Pl',
      TRAIL: 'Trl',
      HILL: 'Hl',
      HIGHWAY: 'Hwy',
      PARKWAY: 'Pkwy',
    }[last] || suffixes.find((s) => s.toUpperCase() === last)
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    !/[A-Z]/.test(parts.join('')) ||
    parts.some(
      (x) =>
        direction.test(x) || /^(UNIT|APT|STE|SUITE|BLDG|LOT|FL|RM)$/.test(x),
    )
  )
    throw Error('Ambiguous street')
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: city,
    municipality_name: municipality,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'CT',
    country_code: 'US',
    county_name: 'Western Connecticut Planning Region',
  }
}
function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 0:00| 12:00:00 AM)?$/.exec(value)
  if (!m) throw Error('Unsupported transfer date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    date > '2025-12-31' ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Bad transfer date')
  return date
}
// CT GIS Office 2025 integrated parcel/CAMA. The layer's FIPS is a
// legacy block group. Use WestCOG and the Census 09190 subdivision codes.
const towns = {
  '04720': 'Bethel',
  '08210': 'Bridgewater',
  '08980': 'Brookfield',
  18500: 'Danbury',
  18850: 'Darien',
  33620: 'Greenwich',
  50580: 'New Canaan',
  50860: 'New Fairfield',
  52630: 'New Milford',
  52980: 'Newtown',
  56060: 'Norwalk',
  63480: 'Redding',
  63970: 'Ridgefield',
  68310: 'Sherman',
  73070: 'Stamford',
  83430: 'Weston',
  83500: 'Westport',
  86370: 'Wilton',
}
const url =
  'https://services3.arcgis.com/3FL1kr7L4LvwA2Kb/arcgis/rest/services/Connecticut_CAMA_and_Parcel_Layer_2025/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{5}-[A-Za-z0-9][A-Za-z0-9 ./_:-]{0,109}$/.test(id) &&
  id.trim() === id &&
  Object.hasOwn(towns, id.slice(0, 5))
// CT GIS Office item 45cc26320c634f64a67f1b6c6afbd9d1 (CC0), layer 0.
// A single parcel does not establish allocation of a bundled sale price.
const fields = [
  'OBJECTID', 'COG', 'Town_Name', 'Collection_year', 'CAMA_Link', 'link_1', 'Link', 'Parcel_ID',
  'Location', 'Location_1', 'Full_Address', 'Property_City', 'Property_Zip', 'Unit_Type',
  'State_Use_Description', 'Zone', 'AYB', 'EYB', 'Living_Area', 'Land_Acres',
  'Number_of_Bedroom', 'Number_of_Baths', 'Number_of_Half_Baths',
  'Sale_Date', 'Prior_Sale_Date', 'Prior_Book_Page',
]
const query = (id) => ({
  where: ["CAMA_Link='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function identify(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing or ambiguous parcel')
  const r = data.features[0]?.attributes
  if (
    !r || Object.keys(r).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(r, field)) ||
    !Array.isArray(data.fields) || data.fields.length !== fields.length ||
    !fields.every((name) => data.fields.some((field) => field?.name === name)) ||
    Object.keys(data.fieldAliases || {}).some((name) => !fields.includes(name))
  )
    throw Error('Unexpected parcel fields')
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    r.COG !== 'Western CT' ||
    r.Town_Name !== towns[id.slice(0, 5)] ||
    r.Collection_year !== '2025' ||
    r.CAMA_Link !== id ||
    r.link_1 !== id ||
    r.Link !== id.slice(6) ||
    !clean(r.Parcel_ID) ||
    missing.test(clean(r.Parcel_ID)) ||
    /^0+$/.test(clean(r.Parcel_ID))
  )
    throw Error('Conflicting municipality, parcel or CAMA join')
  const line = clean(r.Location),
    city = clean(r.Property_City),
    zip = clean(r.Property_Zip)
  if (
    !line ||
    (clean(r.Location_1) && clean(r.Location_1) !== line) ||
    clean(r.Full_Address) !== [line, city, zip, 'CT'].join(', ') ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    !/^06[789]\d\d(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or conflicting property location')
  if (r.Town_Name === 'Bethel' && r.Parcel_ID !== r.Link)
    throw Error('Conflicting Bethel parcel key')
  const address = site(line, clean(r.Town_Name), city, zip)
  if (
    !address.unit_identifier &&
    (clean(r.Unit_Type) || /CONDO|UNIT/.test(clean(r.State_Use_Description)))
  )
    throw Error('Unresolved unit')
  const sales = []
  for (const prefix of ['', 'Prior_']) {
    const raw = r[prefix + 'Sale_Date']
    if (!raw) continue
    // Two-digit years (e.g. Bethel) do not establish the transfer century.
    if (r.Town_Name === 'Bethel' && /^\d{1,2}-[A-Za-z]{3}-\d{2}$/.test(raw)) continue
    const date = day(raw)
    if (sales.length && sales[0].date <= date)
      throw Error('Conflicting transfer chronology')
    sales.push({ date, ref: prefix ? clean(r.Prior_Book_Page) : '' })
  }
  return { r, address, sales }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only a town-prefixed CAMA parcel_id is accepted')
  async function get(q) {
    const reply = await tools.http.request({
      method: 'GET',
      url,
      multiValueQueryString: q,
    })
    if (reply.status !== 200) throw Error('CT CAMA HTTP ' + reply.status)
    return reply
  }
  const response = await get(query(input.parcel_id))
  identify(response.json(), input.parcel_id)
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
