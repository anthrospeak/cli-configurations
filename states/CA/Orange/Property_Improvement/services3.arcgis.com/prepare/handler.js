const endpoint =
  'https://services3.arcgis.com/hPs600I3X0RTaaaq/arcgis/rest/services/Accela_Building_Permits/FeatureServer/0/query'
// The public view exposes Accela calendar dates as UTC midnight milliseconds.
function date(value) {
  if (!Number.isSafeInteger(value) || value % 86400000 !== 0 || value <= 0)
    throw Error('Missing or invalid permit date')
  return new Date(value).toISOString().slice(0, 10)
}
function identity(a) {
  if (
    !Number.isSafeInteger(a?.OBJECTID) ||
    a.OBJECTID < 1 ||
    typeof a.casenumber !== 'string' ||
    !/^[A-Z0-9-]+$/.test(a.casenumber)
  )
    throw Error('Invalid permit identifier')
  return {
    request_identifier: String(a.OBJECTID),
    permit_number: a.casenumber,
    issued: date(a.permitissued),
  }
}
function detail(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected a single permit')
  const a = data.features[0].attributes
  const key = identity(a)
  const m = /^(.+) (ANAHEIM), CA (92\d{3})(?:-(\d{4}))?$/.exec(
    a.address?.trim().toUpperCase().replace(/\s+/g, ' '),
  )
  if (!m) throw Error('Missing or ambiguous permit site')
  const address = street(m[1], m[2], m[3])
  address.plus_four_postal_code = m[4] ?? null
  if (typeof a.parcel !== 'string' || !/^\d{8}$/.test(a.parcel) || /^0+$/.test(a.parcel))
    throw Error('Missing or ambiguous permit parcel')
  const applied = a.applicationreceived == null ? null : date(a.applicationreceived)
  const final = a.permitfinalized == null ? null : date(a.permitfinalized)
  if (
    (applied && applied > key.issued) ||
    (final && final < key.issued) ||
    !['Issued', 'Finaled'].includes(a.casestatus) ||
    (a.casestatus === 'Finaled') !== Boolean(final)
  )
    throw Error('Unconfirmed issuance or inconsistent permit dates')
  return { a, key, address, applied, final }
}
function predicate(key) {
  return (
    'OBJECTID=' +
    key.request_identifier +
    " AND casenumber='" +
    key.permit_number +
    "' AND permitissued=DATE '" +
    key.issued +
    "'"
  )
}

function street(raw, city, zip = null) {
  const line = raw.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = /^([1-9]\d*) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|SITUS|ADDRESS|PENDING|UNNAMED|UNDETERMINED|NOT ASSIGNED|NO STREET|NO NAME|NA|PO BOX|MULTIPLE|VARIOUS|TEST)\b/.test(
      match[2],
    ) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG)\b/.test(match[2]) ||
    /^(?:NONE|NA|UNKNOWN|0+)$/.test(match[3])
  )
    throw Error('Missing or ambiguous situs')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row Walk Park'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix && parts.length > 1) parts.pop()
  else throw Error('Unrecognized street suffix or unmarked unit')
  if (parts.some((p) => direction.test(p) || !/[A-Z]/.test(p)))
    throw Error('Ambiguous street or unit')
  return {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: city,
    street_number: match[1],
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    postal_code: zip,
    plus_four_postal_code: null,
    unit_identifier: match[3] ?? null,
    route_number: null,
  }
}

function calendar(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && date(Date.parse(s)) === s
}
async function query(tools, where, fields, offset = 0) {
  const response = await tools.http.request({
    url: endpoint,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Anaheim HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid Anaheim permit query')
  return { response, data }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !calendar(from) || !calendar(to) || from > to)
    throw Error('Expected only an inclusive date range')
  const where = "permitissued >= DATE '" + from + "' AND permitissued <= DATE '" + to + "'"
  const rows = []
  let last = 0
  for (;;) {
    const { data } = await query(tools, where, 'OBJECTID,casenumber,permitissued', rows.length)
    for (const { attributes: a } of data.features) {
      const key = identity(a)
      if (a.OBJECTID <= last || key.issued < from || key.issued > to)
        throw Error('Duplicate, unordered or out-of-range permit')
      last = a.OBJECTID
      rows.push(key)
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Incomplete permit results')
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d*$/.test(input.request_identifier) ||
    typeof input.permit_number !== 'string' ||
    !/^[A-Z0-9-]+$/.test(input.permit_number) ||
    !calendar(input.issued)
  )
    throw Error('Expected an unchanged permit listing')
  const { response, data } = await query(tools, predicate(input), '*')
  const { key } = detail(data)
  if (Object.keys(key).some((k) => key[k] !== input[k]))
    throw Error('Returned permit differs from listing')
  await tools.capture.save('permit', response)
}
