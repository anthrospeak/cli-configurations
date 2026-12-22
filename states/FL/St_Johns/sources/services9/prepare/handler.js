const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["CO_NO=65 AND PARCEL_ID='" + id + "'"],
})

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')

function parcelId(id) {
  if (typeof id !== 'string' || !/^(?!0{10}$)\d{10}$/.test(id))
    throw Error('Expected ten-digit St. Johns parcel ID as text')
  return id
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  const row = data.features[0].attributes
  if (row.CO_NO !== 65 || row.PARCEL_ID !== id || row.PARCELNO !== id)
    throw Error('Conflicting parcel identity')
  if (!Number.isInteger(row.ASMNT_YR) || row.ASMNT_YR < 1900) throw Error('Invalid assessment year')
  situs(row)
  return row
}
function address(line, locality, postal, second) {
  const required = (v) => {
    const t = text(v).toUpperCase()
    if (
      !t ||
      /^(?:0+|X+|NA|N\/A|[-*]+)$|\b(?:UNK|UNKNOWN|UNDEFINED|NOT ASSIGNED|NO SITUS|NO STREET|TBD|NULL|NONE|VACANT|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NOT AVAILABLE|EXEMPT|REDACTED|CONFIDENTIAL|WITHHELD|INVALID|PENDING|UNNAMED)\b/.test(
        t,
      )
    )
      throw Error('Missing or placeholder situs')
    return t
  }
  const city = required(locality).replaceAll('.', '')
  const zip = /^(3[234]\d{3})(?:-(\d{4}))?$/.exec(required(postal))
  const a =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|S|N|E|W) )?([A-Z0-9 '-]+?)(?: (DR|ST|RD|CT|WAY|PL|PKWY|LN|TRL|CIR|AVE|BLVD|HWY|TER|LOOP|SQ|PT|CV|XING|RUN|PASS|TRCE|WALK|PATH|GLN|BND|LNDG|VW|ISLE|ROW|RDG|CRES|GRV|PLZ|PARK|BCH|DRIVE|STREET|LANE|COURT|ROAD|AVENUE|BOULEVARD))?(?: (NE|NW|SE|SW|S|N|E|W))?(?:,? (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      required(line).replaceAll('.', ''),
    )
  const other = text(second).toUpperCase()
  const unit = other ? /^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)$/.exec(other)?.[1] : null
  if (
    !zip ||
    !a ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/[A-Z]/.test(a[3]) ||
    /\b(?:UNIT|SUITE|STE|APT|PO BOX|P O BOX|BLDG|UNKNOWN)\b/.test(a[3]) ||
    /\b(?:DR|ST|RD|CT|WAY|AVE|LN|BLVD) \d/.test(a[3]) ||
    (other && (!unit || (a[6] && a[6] !== unit)))
  )
    throw Error('Ambiguous project or parcel address')
  const suffix =
    { DRIVE: 'DR', STREET: 'ST', LANE: 'LN', ROAD: 'RD', AVENUE: 'AVE', BOULEVARD: 'BLVD', COURT: 'CT' }[
      a[4]
    ] || a[4]
  return {
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: required(a[3]),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: a[5] || null,
    unit_identifier: unit || a[6] ? required(unit || a[6]) : null,
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] && zip[2] !== '0000' ? zip[2] : null,
    county_name: 'St. Johns',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}

function situs(row) {
  return address(row.PHY_ADDR1, row.PHY_CITY, row.PHY_ZIPCD, row.PHY_ADDR2)
}
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id')
  )
    throw Error('Only parcel_id is accepted')
  const id = parcelId(input.parcel_id)
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (res.status !== 200) throw Error('St. Johns HTTP ' + res.status)
  record(res.json(), id)
  await tools.capture.save('parcel', res)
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
