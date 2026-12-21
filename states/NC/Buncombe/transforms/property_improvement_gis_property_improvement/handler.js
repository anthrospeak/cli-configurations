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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  day(row.opened)
  return "record_id='" + row.request_identifier + "'"
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const m = /^([^,]+)(?:, #([A-Z0-9-]+))?, (ASHEVILLE), NC (28\d{3})$/.exec(clean(a.address))
  if (!m) throw Error('Expected Asheville job site')
  const site = address(m[1], m[3], m[4], m[2])
  for (const hit of clean(a.description).matchAll(/\b(?:APT|UNIT|SUITE|STE)\s*#?\s*(\d+[A-Z0-9-]*)\b/g)) {
    if (hit[1] !== site.unit_identifier) throw invalidSourceRecord;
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
  if ([close, complete].some((x) => x && x < row.opened)) throw invalidSourceRecord;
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
async function output({ input, writeJson, writeRelationship }, primary) {
  const requests = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of input.captures.captures) {
    if (!input.capture_documents[name] || requests[name] || request.method !== 'GET')
      throw Error('Invalid or duplicate source capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  return { link, requests, put, key }
}
async function mapPreparedRecord(helpers) {
  const { input, readCapture } = helpers
  const captures = input.captures.captures
  const name = captures[0]?.name
  const m = /^permit-(\d+)-(\d{4}-\d\d-\d\d)$/.exec(name)
  const row = { request_identifier: input.captures.request_identifier, object_id: m?.[1], opened: m?.[2] }
  const { put, requests, link } = await output(helpers, name)
  const req = requests[name],
    q = req?.multiValueQueryString
  if (captures.length !== 1 || req?.url !== endpoint || q?.where?.length !== 1 || q.where[0] !== filter(row))
    throw invalidSourceRecord;
  const { a, site, improvement } = detail(JSON.parse(await readCapture(name)), row)
  const target = 'property_improvement'
  await put(target, improvement)
  await put('normalized_address', site)
  await link('property_improvement_has_address', target, 'normalized_address')
  // Accela's municipal APN is not a county PIN.
  if (typeof a.apn === 'string' && /^(?!0+$)\d+$/.test(a.apn)) {
    await put('parcel', { parcel_identifier: a.apn })
    await link('parcel_has_property_improvement', 'parcel', target)
  }
  await put('file', {
    name: 'Asheville permit ' + a.record_id,
    document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_improvement_has_file', target, 'file')
  const company = clean(a.business_name)
  if (/\b(?:LLC|INC|CO|CORPORATION|CONTRACTORS|BUILDERS|PLUMBING|ELECTRIC|CONSTRUCTION)\b/.test(company)) {
    await put('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', target, 'company')
    if (typeof a.license_number === 'string' && /^(?!0+$)\d+$/.test(a.license_number)) {
      await put('license', { license_identifier: a.license_number })
      await link('contractor_has_license', 'company', 'license')
    }
  }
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
