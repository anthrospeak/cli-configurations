function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:061-)?(?!0+$)\d{14}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected Snohomish parcel_id only')
  return input.parcel_id.replace(/^061-/, '')
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Missing, conflicting or unsupported Snohomish situs')
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      PLACE: 'Pl',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}

// Snohomish County Assessor, current tax-year Parcels. Request only the
// assessment, property and situs fields. Do not use taxpayer mailing data.
const url =
  'https://services6.arcgis.com/z6WYi9VRHfgwgtyW/arcgis/rest/services/Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["PARCEL_ID='" + id + "'"],
    outFields: [
      'PARCEL_ID,STATUS,TAX_YEAR,USECODE,GIS_SQ_FT,STACKED,TVR,MKIMP,MKLND,MKTTL,SITUSLINE1,SITUSHOUSE,SITUSPREFX,SITUSSTRT,SITUSSTTYP,SITUSPOSTD,SITUSUNIT,SITUSCITY,SITUSSTATE,SITUSZIP',
    ],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (
    typeof id !== 'string' ||
    !/^(?!0+$)\d{14}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one Snohomish County parcel')
  const a = data.features[0].attributes
  if (
    a.PARCEL_ID !== id ||
    a.STATUS !== 'A' ||
    a.SITUSSTATE !== 'WA' ||
    !a.SITUSCITY ||
    !a.SITUSZIP
  )
    throw Error('Inactive, missing or conflicting property')
  const line = [
    a.SITUSHOUSE,
    a.SITUSPREFX,
    a.SITUSSTRT,
    a.SITUSSTTYP,
    a.SITUSPOSTD,
  ]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const site = address(a.SITUSLINE1, a.SITUSUNIT, a.SITUSCITY, a.SITUSZIP)
  if (
    !site.city_name ||
    !site.postal_code ||
    clean(a.SITUSHOUSE) !== site.street_number ||
    clean(a.SITUSSTRT) !== site.street_name ||
    clean(a.SITUSPREFX) !== clean(site.street_pre_directional_text) ||
    clean(a.SITUSPOSTD) !== clean(site.street_post_directional_text) ||
    ![
      line,
      line + ' ' + clean(a.SITUSUNIT),
      line + ' #' + site.unit_identifier,
      line + ' UNIT ' + site.unit_identifier,
    ].includes(clean(a.SITUSLINE1))
  )
    throw Error('Situs components conflict')
  if (
    !/^(19|20)\d\d$/.test(a.TAX_YEAR) ||
    ![a.MKIMP, a.MKLND, a.MKTTL, a.TVR].every(
      (x) => Number.isSafeInteger(x) && x >= 0,
    ) ||
    a.MKIMP + a.MKLND !== a.MKTTL
  )
    throw Error('Missing or inconsistent tax year or assessment')
  return { a, site }
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
  record(r.json(), id)
  await tools.capture.save('account', r)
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
