// Fayette County's historical 2017 CAMA edition. The underlying polygon layer
// is named for its export date in 2018, not the assessment vintage.
const url =
  'https://services5.arcgis.com/Hg5aLg4LtSINzVWa/arcgis/rest/services/2017_CAMA/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:TBD|UNK|UNKNOWN|UNASSIGNED|UNNAMED|NONE|VACANT|NULL|NOT ASSIGNED|NO ADDRESS|N\/A|UNAVAILABLE|UNDEFINED)\b/
function parcelQuery(id) {
  if (typeof id !== 'string' || !/^\d{4}[A-Z0-9 ]{2}[A-Z0-9]{3,6}$/.test(id))
    throw Error('Expected a Fayette parcel identifier including its internal spaces')
  return {
    where: ["PARID='" + id + "'"],
    outFields: ['*'],
    returnCentroid: ['true'],
    returnGeometry: ['false'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function address(a) {
  const pre = clean(a.ADRDIR),
    post = clean(a.ADRSUF2),
    name = clean(a.ADRSTR),
    suf = clean(a.ADRSUF)
  const unit = clean(a.UNITNO),
    kind = clean(a.UNITDESC),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/
  const number = String(a.ADRNO) + clean(a.ADRADD)
  const full = [number, pre, name, suf, post, kind, unit].filter(Boolean).join(' ')
  const legalUnit = /\b(?:UNIT|SUITE)\s*#?\s*([A-Z0-9-]+)/.exec(clean(a.PROP_LOC))
  if (
    ![
      'PHYSICAL_ADDRESS',
      'ADRNO',
      'ADRADD',
      'ADRDIR',
      'ADRSTR',
      'ADRSUF',
      'ADRSUF2',
      'UNITNO',
      'UNITDESC',
      'UNIT',
    ].every((k) => Object.hasOwn(a, k)) ||
    !Number.isSafeInteger(a.ADRNO) ||
    a.ADRNO <= 0 ||
    !/^\d+[A-Z]?$/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT)\b/.test(name) ||
    (suf && !/^[A-Z]+$/.test(suf)) ||
    missing.test(full) ||
    clean(a.PHYSICAL_ADDRESS) !== full ||
    (kind && !/^(UNIT|STE|SUITE|APT|#)$/.test(kind)) ||
    (kind && !unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (legalUnit && legalUnit[1] !== unit) ||
    (!unit && a.UNIT > 0)
  )
    throw Error('Missing or conflicting physical address or unit')
  // CITY, STATE and ZIP5 are owner mailing fields. This layer has no situs locality.
  return {
    country_code: 'US',
    county_name: 'Fayette',
    state_code: 'GA',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_suffix_type: suf ? suf[0] + suf.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function unpack(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARID !== id ||
    a.PARCEL_NO !== id ||
    !(a.OBJECTID > 0)
  )
    throw Error('Missing, ambiguous or conflicting Fayette parcel')
  address(a)
  return feature
}
function assessment(a) {
  if (
    ![a.LAND_TOTAL, a.BLDG_TOTAL, a.ASSD_VALUE, a.MKT_VALUE].every(
      (v) => Number.isFinite(v) && v >= 0,
    ) ||
    a.MKT_VALUE <= 0 ||
    a.LAND_TOTAL + a.BLDG_TOTAL !== a.MKT_VALUE ||
    a.ASSD_VALUE > a.MKT_VALUE
  )
    throw Error('Missing or inconsistent 2017 assessment')
  return {
    tax_year: 2017,
    property_building_amount: a.BLDG_TOTAL,
    property_land_amount: a.LAND_TOTAL,
    property_assessed_value_amount: a.ASSD_VALUE,
    property_market_value_amount: a.MKT_VALUE,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
export async function fetch({ tools, input, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  async function get(multiValueQueryString) {
    const r = await tools.http.request({ method: 'GET', url, multiValueQueryString })
    if (r.status !== 200) throw Error('Fayette CAMA HTTP ' + r.status)
    return r
  }
  const response = await get(parcelQuery(id))
  const a = unpack(response.json(), id).attributes
  assessment(a)
  await tools.capture.save('parcel', response)
}
