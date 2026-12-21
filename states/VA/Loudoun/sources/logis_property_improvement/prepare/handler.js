// Loudoun County, Virginia, Office of Mapping and Geographic Information.
const validPin = (x) => typeof x === 'string' && /^(?!0+$)\d{12}$/.test(x)
const clean = (x) => x?.trim().toUpperCase().replace(/\s+/g, ' ') || ''
const bad =
  /\b(?:TEST|UNKNOWN|NONE|NULL|N A|NA|UNK|NOT KNOWN|NOT APPLICABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO ADDRESS|NO SITUS|REDACTED|ADDRESS|TBD|T B D|TBA|MULTIPLE|VARIOUS|VACANT|UNAVAILABLE|UNNAMED|UNADDRESSED|UNASSIGNED|UNDETERMINED|UNDEFINED|MISSING|PENDING|PO BOX|P O BOX|X+)\b/
const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function situs(line, zip, city = null, town = null) {
  const street = clean(line)
  const marked = street.match(
    / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const parts = (marked ? street.slice(0, marked.index) : street).split(' ')
  const number = parts.shift()
  const pre = dir.test(parts[0]) && parts.length > 2 ? parts.shift() : null
  const post = dir.test(parts.at(-1)) && parts.length > 2 ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    'Aly Ave Blvd Bnd Cir Cmn Ct Cv Dr Fwy Gln Grv Hwy Ln Loop Mews Ml Park Pass Path Pike Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Trce Trl Tpke Vis Vw Walk Way Xing'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^([A-Z0-9][A-Z0-9'-]*)( [A-Z0-9][A-Z0-9'-]*)*$/.test(name) ||
    /\b(?:UNIT|SUITE|APT|STE|BLDG|LOT|PARCEL|N|E|W|S|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    bad.test(street) ||
    (marked && /^(?:0+|UNIT|SUITE|APT|STE)$/.test(marked[1])) ||
    [city, town].some(
      (x) => x != null && (!/^[A-Z][A-Z '-]+$/.test(x) || bad.test(x)),
    ) ||
    !/^201\d\d(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or ambiguous Loudoun situs')
  const site = {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: marked?.[1] || null,
    city_name: city,
    county_name: 'Loudoun',
    state_code: 'VA',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    route_number: null,
  }
  if (town) site.municipality_name = town
  return site
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete GIS response')
  return data.features.map((f) => f.attributes)
}
const url =
  'https://logis.loudoun.gov/gis/rest/services/Projects/ResBuildingPermits/MapServer/0/query'
function day(d) {
  if (
    typeof d !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(d) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Invalid calendar date')
  return d
}
function date(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ![0, 14400000, 18000000].includes(ms % 86400000)
  )
    throw Error('Missing or invalid permit date')
  return day(new Date(ms).toISOString().slice(0, 10))
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !==
      'issued,object_id,parcel_id,permit_number' ||
    Object.values(row).some((v) => typeof v !== 'string') ||
    !/^[1-9]\d*$/.test(row.object_id) ||
    !/^B\d+$/.test(row.permit_number) ||
    !validPin(row.parcel_id) ||
    !day(row.issued)
  )
    throw Error('Expected unchanged permit list row')
}
function selector(a) {
  if (!Number.isSafeInteger(a.OBJECTID)) throw Error('Invalid permit key')
  const row = {
    object_id: String(a.OBJECTID),
    permit_number: a.PERMIT_NUMBER,
    parcel_id: a.PIN,
    issued: date(a.BP_ISSUE_DATE),
  }
  check(row)
  return row
}
const query = (row) => ({
  where: [
    `OBJECTID=${row.object_id} AND PERMIT_NUMBER='${row.permit_number}' AND PIN='${row.parcel_id}' AND BP_ISSUE_DATE=DATE '${row.issued}'`,
  ],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function permit(data, row) {
  const rows = features(data),
    a = rows[0]
  if (
    rows.length !== 1 ||
    Object.entries(selector(a)).some(([k, v]) => row[k] !== v)
  )
    throw Error('Missing, changed or ambiguous permit')
  const month =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(
      ' ',
    )[Number(row.issued.slice(5, 7)) - 1]
  if (
    a.MONTH_ISSUED !== month ||
    a.MONTH_DISPLAY !== row.issued.slice(5, 7) + '-' + month
  )
    throw Error('Conflicting permit month')
  const site = situs(
    a.STREET_ADDRESS,
    String(a.ZI_ZIP),
    null,
    clean(a.TO_TOWN) || null,
  )
  if (
    !site.unit_identifier &&
    (!a.PIN.endsWith('000') ||
      !/^(?:SINGLE-FAMILY DETACHED|SINGLE-FAMILY ATTACHED)$/.test(a.UNIT_TYPE))
  )
    throw Error('Unresolved residential unit')
  const final = a.BP_FINAL_DATE == null ? null : date(a.BP_FINAL_DATE)
  if (final && final < row.issued) throw Error('Conflicting final date')
  return { site, final }
}
async function request(tools, q) {
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: q,
  })
  if (r.status !== 200) throw Error('Loudoun permits HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || day(from) > day(to))
    throw Error('Dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const response = await request(tools, {
    where: [
      `BP_ISSUE_DATE >= DATE '${from}' AND BP_ISSUE_DATE < DATE '${end}'`,
    ],
    outFields: ['OBJECTID,PERMIT_NUMBER,PIN,BP_ISSUE_DATE'],
    orderByFields: ['OBJECTID ASC'],
    returnGeometry: ['false'],
    f: ['json'],
  })
  const rows = features(response.json()).map(selector)
  if (
    rows.some(
      (r, i) =>
        r.issued < from ||
        r.issued > to ||
        (i && Number(r.object_id) <= Number(rows[i - 1].object_id)),
    )
  )
    throw Error('Conflicting permit list')
  return { rows, portalTotal: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('No additional selectors')
  check(input)
  const response = await request(tools, query(input))
  permit(response.json(), input)
  await tools.capture.save('permit', response)
}
