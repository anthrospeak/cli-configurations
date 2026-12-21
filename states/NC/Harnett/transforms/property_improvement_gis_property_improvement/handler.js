const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const endpoint = 'https://gis.harnett.org/arcgis/rest/services/Planning/Permits/MapServer/0/query'
function date(ms) {
  check(
    Number.isSafeInteger(ms) && ms > Date.UTC(1900, 0, 1) && ms !== 0 && ms < Date.UTC(2100, 0, 1),
    'Invalid permit date',
  )
  return new Date(ms).toISOString().slice(0, 10)
}
function day(text) {
  check(
    typeof text === 'string' && /^\d{4}-\d\d-\d\d$/.test(text) && date(Date.parse(text)) === text,
    'Expected ISO date',
  )
  return text
}
function records(data) {
  check(
    !data.error && !data.exceededTransferLimit && Array.isArray(data.features),
    'Incomplete permit response',
  )
  return data.features.map((x) => x.attributes)
}
function filter(row) {
  check(
    typeof row.request_identifier === 'string' &&
      /^[A-Z0-9]+-[A-Z0-9-]+$/.test(row.request_identifier) &&
      typeof row.record_id === 'string' &&
      /^[A-Za-z0-9_:-]+$/.test(row.record_id),
    'Invalid permit selector',
  )
  day(row.issue_date)
  return "PERMIT_NO='" + row.request_identifier + "'"
}
function identity(a) {
  const item = {
    request_identifier: a.PERMIT_NO,
    record_id: a.RECORDID,
    issue_date: date(a.Issued_Date),
  }
  filter(item)
  return item
}
function detail(data, row) {
  const results = records(data)
  check(results.length === 1, 'Missing or duplicate permit')
  const a = results[0],
    item = identity(a)
  check(
    Object.keys(item).every((k) => item[k] === row[k]) &&
      valid(a.PIN) &&
      a.County === 'Harnett' &&
      a.Country === 'US' &&
      a.State === 'NC' &&
      a.SITE_GEOTYPE === 'ADDRESS' &&
      String(a.AddressID) === a.SITE_ALTERNATE_ID &&
      a.AddressID > 0 &&
      clean(a.RoadName) === clean(a.Road) &&
      (!clean(a.Unit_Type) || clean(a.Unit)),
    'Conflicting permit or location',
  )
  const site = address(
    ...[
      a.AddressNumber,
      a.RoadPrefixDirection,
      [a.RoadPrefixType, a.RoadName].filter(Boolean).join(' '),
      a.RoadSuffixType,
      a.RoadSuffixDirection,
      a.Unit,
      a.City,
      a.ZIP,
      a.FullAddress,
    ].map(clean),
  )
  const applied = a.Applied_Date == null ? null : date(a.Applied_Date),
    closed = a.Finaled_Date == null ? null : date(a.Finaled_Date)
  check(
    (!applied || applied <= item.issue_date) && (!closed || closed >= item.issue_date),
    'Inconsistent permit chronology',
  )
  return { a, site, applied, closed }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source.replace(/-/g, '_')
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !valid(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

async function mapPreparedRecord(helpers) {
  const { caps, put, link, finish } = context(helpers)
  const cap = caps[0],
    req = cap?.request,
    q = req?.multiValueQueryString
  const data = JSON.parse(await helpers.readCapture(cap.name))
  const found = records(data)
  check(found.length === 1, 'Missing or duplicate permit')
  const row = identity(found[0])
  check(
    cap.name === 'permit-' + row.issue_date &&
      req.method === 'GET' &&
      req.url === endpoint &&
      Object.keys(q).length === 4 &&
      q.where?.length === 1 &&
      q.where[0] === filter(row) &&
      q.outFields?.join() === '*' &&
      q.returnGeometry?.join() === 'false' &&
      q.f?.join() === 'json' &&
      helpers.input.captures.request_identifier === row.request_identifier,
    'Wrong permit request',
  )
  const { a, site, applied, closed } = detail(data, row)
  const kind = clean(a.PermitType),
    sub = clean(a.PermitSubType),
    status = clean(a.STATUS)
  const types = {
    'BUILDING RESIDENTIAL': 'ResidentialConstruction',
    'BUILDING COMMERCIAL': 'CommercialConstruction',
    'SINGLE FAMILY DWELLING': 'ResidentialConstruction',
  }
  const type = /SOLAR/.test(sub)
    ? 'Solar'
    : /MANUFACTURED HOME|\bMFH\b/.test(sub)
      ? 'MobileHomeRV'
      : /^ELEC/.test(kind)
        ? 'Electrical'
        : /^PLUMB/.test(kind)
          ? 'Plumbing'
          : /^MECH/.test(kind) || /\bHVAC\b/.test(clean(a.DESCRIPTION))
            ? 'MechanicalHVAC'
            : /DEMOLITION/.test(kind + ' ' + sub)
              ? 'Demolition'
              : types[kind]
  check(type, 'Unsupported permit type')
  const states = {
    FINALED: 'Completed',
    'CERTIFICATE OF OCCUP': 'Completed',
    ISSUED: 'Permitted',
    APPROVED: 'Permitted',
    VOID: 'Cancelled',
    CANCELLED: 'Cancelled',
    EXPIRED: null,
    'ON HOLD': 'OnHold',
  }
  check(Object.hasOwn(states, status), 'Unknown permit status')
  const permit = {
    permit_number: a.PERMIT_NO,
    application_received_date: applied,
    permit_issue_date: row.issue_date,
    permit_close_date: closed,
    completion_date: null,
    improvement_status: states[status],
    improvement_type: type,
    contractor_type: null,
  }
  if (a.FEES_CHARGED != null) {
    check(Number.isFinite(a.FEES_CHARGED) && a.FEES_CHARGED >= 0, 'Invalid permit fee')
    permit.fee = a.FEES_CHARGED
  }
  if (/\bREPLACEMENT\b/.test(sub)) permit.improvement_action = 'Replacement'
  else if (/\bNEW\b/.test(sub)) permit.improvement_action = 'New'
  else if (type === 'Demolition') permit.improvement_action = 'Remove'
  const add = (type, obj) => put(type, obj, cap.name)
  await add('property_improvement', permit)
  await add('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await add('parcel', { parcel_identifier: a.PIN })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await add('property', {
    parcel_identifier: a.PIN,
    property_type: 'LandParcel',
    property_legal_description_text: clean(a.LegalDescription) || null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  const name = clean(a.CONTRACTOR_NAME)
  if (
    !bad.test(name) &&
    /\b(?:LLC|INC|CO|CORP|LTD|COMPANY|CONSTRUCTION|MOBILE HOME TRANSIT|ELECTRIC|HEATING & AIR)\.?$/.test(
      name,
    )
  ) {
    await add('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  finish()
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
