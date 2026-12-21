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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const month =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(
      ' ',
    )[Number(row.issued.slice(5, 7)) - 1]
  if (
    a.MONTH_ISSUED !== month ||
    a.MONTH_DISPLAY !== row.issued.slice(5, 7) + '-' + month
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const final = a.BP_FINAL_DATE == null ? null : date(a.BP_FINAL_DATE)
  if (final && final < row.issued) throw invalidSourceRecord;
  return { site, final }
}
function verify(c, q, name) {
  const req = c.request
  const actual = req.multiValueQueryString
  if (
    c.name !== name ||
    c.type !== 'json' ||
    c.path !== 'captures/' + name + '.json' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(actual).length ||
    Object.entries(q).some(
      ([k, [v]]) =>
        !Array.isArray(actual[k]) ||
        actual[k].length !== 1 ||
        actual[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
}
async function writer({ writeJson, writeRelationship, input }, c) {
  const src = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const doc = input.capture_documents?.[c.name]
  if (!doc) throw Error('Missing embedded GIS evidence')
  await writeJson(src, c.request)
  await link('source_http_request_has_source_document', src, doc)
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, src)
  }
  const original_url =
    url +
    '?' +
    Object.entries(c.request.multiValueQueryString)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  return { emit, link, original_url }
}
async function mapPreparedRecord(ctx) {
  const [c, ...more] = ctx.input.captures.captures
  const m =
    /^OBJECTID=(\d+) AND PERMIT_NUMBER='(B\d+)' AND PIN='(\d+)' AND BP_ISSUE_DATE=DATE '(\d{4}-\d\d-\d\d)'$/.exec(
      c?.request?.multiValueQueryString?.where?.[0],
    )
  if (more.length || !m) throw Error('Expected one dated permit capture')
  const row = {
    object_id: m[1],
    permit_number: m[2],
    parcel_id: m[3],
    issued: m[4],
  }
  check(row)
  verify(c, query(row), 'permit')
  const { site, final } = permit(
    JSON.parse(await ctx.readCapture('permit')),
    row,
  )
  const { emit, link, original_url } = await writer(ctx, c)
  await emit('normalized_address', site)
  await emit('parcel', { parcel_identifier: row.parcel_id })
  await emit('property_improvement', {
    permit_number: row.permit_number,
    permit_issue_date: row.issued,
    improvement_type: 'ResidentialConstruction',
    improvement_status: final ? 'Completed' : 'Permitted',
    completion_date: final,
    contractor_type: null,
  })
  await emit('file', {
    name: 'Loudoun County residential permit ' + row.permit_number + '.json',
    original_url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
