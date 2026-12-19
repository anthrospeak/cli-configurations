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
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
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
    county_name: 'Kent',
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

const url = 'https://pride.kentcountyde.gov/print/print/'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{17}$)\d{17}$/.test(id))
    throw Error('Expected compact Kent map number')
  return { propertyid: [id] }
}
function field(s, label) {
  const parts = s.split('<b>' + label + ':</b>')
  if (parts.length !== 2) throw Error('Expected a single ' + label)
  return clean(
    parts[1]
      .split('</div>')[0]
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'"),
  )
}
function card(s, id) {
  const models = [...s.matchAll(/var model = (\{[^\r\n]+\});/g)]
  if (
    models.length !== 1 ||
    !s.includes('KENT COUNTY LEVY COURT') ||
    !s.includes('PROPERTY RECORD REPORT') ||
    !s.includes('</html>')
  )
    throw Error('Missing or ambiguous Kent report')
  const a = JSON.parse(models[0][1])
  query(a.PropertyID)
  const parts = [a.ParcelID1, a.ParcelID2, a.ParcelID3, a.ParcelID4, a.ParcelID5, a.ParcelID6]
  if (
    a.PropertyID !== id ||
    a.ParcelID !== field(s, 'Parcel ID') ||
    !/^\d \d{2} \d{5} \d{2} \d{4} \d{3}$/.test(a.ParcelID) ||
    parts.join(' ') !== a.ParcelID ||
    parts.join('') !== id ||
    a.ParcelID7 ||
    a.IsMultiPropertyLocation ||
    a.LocationEndNumber ||
    a.AlternateStreetNumber
  )
    throw Error('Conflicting or multiple Kent parcels')
  const line = field(s, 'Location Address')
  if (
    !/^199\d{2}$/.test(a.LocationZip) ||
    !clean(a.LocationCity) ||
    line !== clean(a.FormattedLocation) + ', ' + clean(a.LocationCity) + ', DE ' + a.LocationZip
  )
    throw Error('Unverified location address')
  const site = address(a.FormattedLocation, clean(a.LocationCity), a.LocationZip)
  if (
    site.street_number !== clean(a.StreetNumber) ||
    site.street_name !== clean(a.StreetName) ||
    clean(site.street_pre_directional_text) !== clean(a.StreetDirection) ||
    [a.CondoUnit, a.ApartmentUnitNumber].some((u) => clean(u) && clean(u) !== site.unit_identifier)
  )
    throw Error('Conflicting address fields')
  if (
    field(s, 'Property Type') !== clean(a.LandUseCodeDescription) ||
    field(s, 'Legal Description') !== clean(a.LegalDescription)
  )
    throw Error('Contradictory property details')
  return { a, site }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Kent property report HTTP ' + r.status)
  const { a } = card(r.text(), id)
  await tools.capture.save('record', r)
}
