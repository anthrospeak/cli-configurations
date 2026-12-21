const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw Error('Incomplete or conflicting Buncombe situs')
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
// City of Asheville Accela Permits View. The date filter is the record's
// opening day. This feed does not label an issue date.
const endpoint =
  'https://gis.ashevillenc.gov/server/rest/services/Permits/AccelaPermitsView/MapServer/2/query'
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    !new Date(value).toISOString().startsWith(value)
  )
    throw Error('Invalid permit day')
  return value
}
function calendar(t) {
  if (!Number.isSafeInteger(t)) throw Error('Missing permit date')
  return day(new Date(t).toISOString().slice(0, 10))
}
function identity(a) {
  if (!Number.isSafeInteger(a.objectid) || a.objectid < 1 || !/^\d\d-\d{5}$/.test(a.record_id))
    throw Error('Invalid Asheville record')
  return { request_identifier: a.record_id, object_id: String(a.objectid), opened: calendar(a.date_opened) }
}
function filter(row) {
  if (
    typeof row.request_identifier !== 'string' ||
    !/^\d\d-\d{5}$/.test(row.request_identifier) ||
    typeof row.object_id !== 'string' ||
    !/^\d+$/.test(row.object_id)
  )
    throw Error('Invalid permit selector')
  day(row.opened)
  return "record_id='" + row.request_identifier + "'"
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
  return data.features.map((x) => x.attributes)
}
function detail(data, row) {
  const items = features(data)
  if (items.length !== 1) throw Error('Missing or ambiguous municipal permit')
  const a = items[0],
    found = identity(a)
  const status = clean(a.record_status)
  if (
    Object.keys(found).some((k) => found[k] !== row[k]) ||
    a.record_module !== 'Permits' ||
    a.record_type_group !== 'Permits' ||
    status !== clean(a.status) ||
    !['CO ISSUED', 'ISSUED', 'FINALED', 'COC ISSUED'].includes(status) ||
    clean(a.apn) !== clean(a.parcel_number)
  )
    throw Error('Unconfirmed or conflicting Asheville permit')
  const m = /^([^,]+)(?:, #([A-Z0-9-]+))?, (ASHEVILLE), NC (28\d{3})$/.exec(clean(a.address))
  if (!m) throw Error('Expected Asheville job site')
  const site = address(m[1], m[3], m[4], m[2])
  for (const hit of clean(a.description).matchAll(/\b(?:APT|UNIT|SUITE|STE)\s*#?\s*(\d+[A-Z0-9-]*)\b/g)) {
    if (hit[1] !== site.unit_identifier) throw Error('Conflicting unit in scope of work')
  }
  const kind = clean(a.record_type)
  const type = [
    [/FIRE ALARM|FIRE SPRINKLER/, 'FireProtectionSystem'],
    [/PLUMBING/, 'Plumbing'],
    [/ELECTRICAL/, 'Electrical'],
    [/MECHANICAL/, 'MechanicalHVAC'],
    [/DEMOLITION/, 'Demolition'],
    [/ADDITION/, 'BuildingAddition'],
    [/^RES: (?:ALTERATIONS|NEW CONSTRUCTION|REPAIR)/, 'ResidentialConstruction'],
    [/^COM: (?:ALTERATIONS|NEW CONSTRUCTION|REPAIR)/, 'CommercialConstruction'],
  ].find(([r]) => r.test(kind))?.[1]
  if (!type) throw Error('No supported construction type')
  const action =
    [
      [/ALTERATIONS/, 'Alteration'],
      [/ADDITION/, 'Addition'],
      [/NEW CONSTRUCTION/, 'New'],
      [/REPAIR/, 'Repair'],
      [/DEMOLITION/, 'Remove'],
    ].find(([r]) => r.test(kind))?.[1] || null
  const close = a.date_closed == null ? null : calendar(a.date_closed)
  const complete = a.date_completed == null ? null : calendar(a.date_completed)
  if ([close, complete].some((x) => x && x < row.opened)) throw Error('Conflicting permit dates')
  return {
    a,
    site,
    improvement: {
      permit_number: a.record_id,
      improvement_type: type,
      improvement_action: action,
      improvement_status: status === 'ISSUED' ? 'Permitted' : 'Completed',
      completion_date: complete,
      permit_close_date: close,
      contractor_type: null,
    },
  }
}
async function query(tools, where, fields) {
  const r = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (r.status !== 200) throw Error('Permit HTTP ' + r.status)
  return r
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || day(from) > day(to)) throw Error('Expected opening dates only')
  const rows = [],
    seen = new Set()
  for (let d = from; d <= to; ) {
    const end = calendar(Date.parse(d) + 86400000)
    const clause = "date_opened >= DATE '" + d + "' AND date_opened < DATE '" + end + "'"
    const response = await query(tools, clause, 'objectid,record_id,date_opened')
    for (const a of features(response.json())) {
      if (!/^\d\d-\d{5}$/.test(a.record_id)) continue
      const row = identity(a)
      if (row.opened !== d || seen.has(row.object_id)) throw Error('Ambiguous daily permit list')
      seen.add(row.object_id)
      rows.push(row)
    }
    d = end
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'object_id,opened,request_identifier'
  )
    throw Error('Expected only an unchanged daily permit row')
  const response = await query(tools, filter(input), '*')
  detail(response.json(), input)
  await tools.capture.save('permit-' + input.object_id + '-' + input.opened, response)
}
