// Mead & Hunt public view of City of Rehoboth Beach tax parcels, ArcGIS item 6aecf52bf516470fb42138e6f9c2b5d9.
// County account references, city record identifiers and street components must all agree.
const url =
  'https://services2.arcgis.com/2gKap7KMz7fy1U4a/arcgis/rest/services/TaxParcelsImperviousSurfacesPublicView/FeatureServer/0/query'
const parcel = /^334-\d{2}\.\d{2}-[1-9]\d{0,4}\.\d{2}$/
function query(id) {
  if (typeof id !== 'string' || !parcel.test(id)) throw Error('Expected Rehoboth Beach county account')
  return {
    where: ["COUNTY_ACC='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    typeof a?.COUNTY_ACC !== 'string' ||
    !parcel.test(a.COUNTY_ACC) ||
    a.PIN !== a.COUNTY_ACC.replaceAll('-', '') ||
    a.sussex_parcel_number !== a.COUNTY_ACC ||
    a.sussex_parent_parcel !== a.COUNTY_ACC ||
    !Number.isSafeInteger(a.corb_parcelid) ||
    a.corb_parcelid <= 0 ||
    String(a.corb_parcelid) !== a.parcelid ||
    a.parcel_id_txt !== a.parcelid ||
    a.Status !== 'A' ||
    a.status_1 !== 'A' ||
    a.Units !== 1 ||
    a.Modified !== 0 ||
    !['Y', 'N'].includes(a.vacant_lot) ||
    !(a.Parcel_Acres > 0) ||
    !Number.isFinite(a.Parcel_Acres)
  )
    throw Error('Missing, ambiguous or conflicting Rehoboth Beach parcel')
  const rings = f.geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    JSON.stringify(rings[0][0]) !== JSON.stringify(rings[0].at(-1)) ||
    rings[0].some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -75.12 ||
        x > -75.05 ||
        y < 38.69 ||
        y > 38.75,
    )
  )
    throw Error('Invalid parcel polygon')
  return { a, ring: rings[0] }
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(
    /^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/,
    '$1 $4 $2 $3',
  )
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2]))
    throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Unsupported or ambiguous address')
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Sussex',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

function situs(a) {
  if (
    [a.street_number, a.street_name, a.street_type, a.address_full].some(
      (s) => typeof s !== 'string' || !clean(s),
    ) ||
    typeof a.street_number_suffix !== 'string' ||
    typeof a.unit_number !== 'string'
  )
    throw Error('Missing address fields')
  const site = address(a.address_full)
  if (
    site.street_number !== clean(a.street_number) + clean(a.street_number_suffix) ||
    [site.street_pre_directional_text, site.street_name].filter(Boolean).join(' ') !==
      clean(a.street_name) ||
    site.street_suffix_type.toUpperCase() !== clean(a.street_type) ||
    site.street_post_directional_text ||
    (site.unit_identifier ?? '') !== clean(a.unit_number)
  )
    throw Error('Street or unit conflict')
  return site
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
  const { a } = record(r.json())
  if (a.COUNTY_ACC !== id) throw Error('Parcel mismatch')
  situs(a)
  await tools.capture.save('record', r)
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
