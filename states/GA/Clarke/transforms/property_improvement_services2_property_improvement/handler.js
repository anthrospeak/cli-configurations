const base =
  'https://services2.arcgis.com/xSEULKvB31odt3XQ/arcgis/rest/services/PermitsRelationshipClass/FeatureServer/'
const layer = base + '0/query',
  table = base + '2/query'
const format = /^[A-Z]{2,8}-\d+-\d{4}$/
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
function date(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || iso(Date.parse(day)) !== day)
    throw invalidSourceRecord;
  return Date.parse(day)
}
function row(a) {
  if (
    !Number.isSafeInteger(a.OBJECTID_12) ||
    a.OBJECTID_12 <= 0 ||
    typeof a.PERMITNUMB !== 'string' ||
    !format.test(a.PERMITNUMB) ||
    !Number.isSafeInteger(a.ISSUEDATE) ||
    a.ISSUEDATE % 86400000 !== 0
  )
    throw Error('Invalid Clarke permit record')
  return {
    request_identifier: String(a.OBJECTID_12),
    permit_number: a.PERMITNUMB,
    issue_date: iso(a.ISSUEDATE),
  }
}
function query(where, fields = '*') {
  return { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] }
}
function queries(input) {
  const { request_identifier: id, permit_number: number, issue_date: day } = input
  if (
    Object.keys(input).sort().join() !== 'issue_date,permit_number,request_identifier' ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(id) ||
    typeof number !== 'string' ||
    !format.test(number)
  )
    throw invalidSourceRecord;
  date(day)
  return [
    query(
      'OBJECTID_12 = ' + id + " AND PERMITNUMB = '" + number + "' AND ISSUEDATE = DATE '" + day + "'",
    ),
    query("PERMITNUMBER = '" + number + "'"),
  ]
}
function one(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  return body.features[0].attributes
}
function verify(a, b, input) {
  const item = row(a)
  const [year, month, day] = item.issue_date.split('-').map(Number)
  const printed = month + '/' + day + '/' + year
  if (
    Object.keys(item).some((k) => item[k] !== input[k]) ||
    !Number.isSafeInteger(b.OBJECTID) ||
    b.OBJECTID < 1 ||
    a.PERMITNUMB !== b.PERMITNUMBER ||
    a.ISSUEDATE !== b.ISSUEDATE ||
    a.DateIssue !== printed ||
    b.ISSDate !== printed ||
    typeof a.PARCEL_NO !== 'string' ||
    !/^\d{3}[A-Z0-9]{0,2} {1,4}[A-Z]?\d{3}[A-Z0-9]{0,4}$/.test(a.PARCEL_NO) ||
    !/[1-9]/.test(a.PARCEL_NO) ||
    a.PARCEL_NO !== a.PARCELNUMB ||
    a.PARCEL_NO !== b.PARCELNUMB ||
    a.NAME !== b.STATUS ||
    a.NAME_1 !== b.STATUS ||
    a.VALUE !== b.VALUE ||
    a.DESCRIPTIO?.trim() !== b.DESCRIPTION?.trim()
  )
    throw Error('Conflicting Clarke permit details')
}
function evidence(ctx) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  async function source(name, url, query) {
    const req = input.captures.captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString,
      doc = input.capture_documents?.[name]
    if (
      !q ||
      req.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Clarke request')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    if (doc) await link('source_http_request_has_source_document', key, doc)
    return key
  }
  async function entity(type, data, req, index = '') {
    const key = type + index
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, req)
    return key
  }
  async function file(name, url, query, req, index = '') {
    const original_url =
      url +
      '?' +
      Object.entries(query)
        .map(
          ([k, v]) =>
            k +
            '=' +
            encodeURIComponent(v[0]).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
        )
        .join('&')
    return entity('file', { name, original_url }, req, index)
  }
  return { link, source, entity, file }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO SITUS|NOT ON FILE|NOT YET ASSIGNED|UNDEVELOPED|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  }
}

// Only the actual parcel address and the dedicated unit column establish situs.
// CITY, STATE and ZIP beside OWNER_ADD describe the owner's mailing address.
function street(line, unit, city = '', zip = '', state = 'GA') {
  const words = clean(line).split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return address(number, pre, words.join(' '), type, post, unit, city, zip, state)
}
function checkUnit(legal, unit) {
  const matches = [...clean(legal).matchAll(/\bUNIT\b\s*#?\s*([A-Z0-9-]+)/g)]
  if (matches.length > 1 || matches.some((m) => m[1] !== unit))
    throw invalidSourceRecord;
}
function parcelSite(a) {
  const line = clean(a.PAR_ADD),
    unit = clean(a.unit)
  if (
    !Object.hasOwn(a, 'unit') ||
    typeof a.PAR_ADD !== 'string' ||
    !line ||
    !clean(a.HOUSE) ||
    !clean(a.STNAM_TYP) ||
    line !== clean(a.HOUSE) + ' ' + clean(a.STNAM_TYP) ||
    (clean(a.FLOOR) && !unit)
  )
    throw invalidSourceRecord;
  checkUnit(a.LEGAL_DESC, unit)
  return { ...street(line, unit), county_name: 'Clarke' }
}
function description(a) {
  const legal = clean(a.LEGAL_DESC)
  const subdivision =
    /^UNIT [A-Z0-9-]+ - (?:PHASE \d+ - )?([A-Z][A-Z0-9 ']+)$/.exec(legal)?.[1] ||
    /^LOT [A-Z0-9]+ BL\. [A-Z0-9]+ - ([A-Z0-9 ']+?)(?: - SEC \d+)?$/.exec(legal)?.[1]
  const lot = /\bLOT:? ([A-Z0-9]+)\b/.exec(legal)?.[1]
  const block = /\b(?:BL\.|BLK:) ([A-Z0-9]+)\b/.exec(legal)?.[1]
  return { legal: legal || null, lot: lot || null, block: block || null, subdivision }
}
async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures
  if (captures.length !== 2) throw invalidSourceRecord;
  const read = (k) => one(JSON.parse(ctx.readCaptureBytes(k).toString()))
  const a = read('map'),
    b = read('detail')
  const item = row(a)
  verify(a, b, item)
  const [q1, q2] = queries(item)
  const { source, entity, link, file } = evidence(ctx)
  const map = await source('map', layer, q1),
    detail = await source('detail', table, q2)
  const site = parcelSite(a)
  const desc = clean(b.DESCRIPTION)
  // A permit description can narrow a map parcel to a different site.
  const printedStreet =
    /\b([1-9]\d*) ([A-Z0-9 .'-]+? (?:RD|ST|LN|DR|AVE|CT|CIR|WAY|PL|BLVD|PKWY|HWY))\b/.exec(desc)
  if (printedStreet && clean(a.PAR_ADD) !== printedStreet[0]) throw Error('Conflicting permit street')
  const mentioned = /\b(?:APT|SUITE|UNIT|STE)\s*#?\s+([A-Z0-9-]+)\b/.exec(desc)
  if (
    (mentioned && mentioned[1] !== site.unit_identifier) ||
    /\b(?:TWO|MULTIPLE|BOTH|\d+) UNITS\b/.test(desc)
  )
    throw invalidSourceRecord;
  const { legal, subdivision } = description(a)
  const property = {
    parcel_identifier: a.PARCEL_NO,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (subdivision) property.subdivision = subdivision
  const kind = b.NAME?.replace(/^BLD - /, '')
  const type = {
    Electrical: 'Electrical',
    Mechanical: 'MechanicalHVAC',
    Plumbing: 'Plumbing',
    Gas: 'GasInstallation',
    Demolition: 'Demolition',
    Pool: 'PoolSpaInstallation',
    'Manufactured Home': 'MobileHomeRV',
    'Commercial Building': 'CommercialConstruction',
    'Relocation Permit': 'StructureMove',
    'Residential - Duplex': 'ResidentialConstruction',
    'Residential - MFD': 'ResidentialConstruction',
    'Residential - SFR': 'ResidentialConstruction',
    'Water / Sewer': 'UtilitiesConnection',
    'Temporary Structure': 'GeneralBuilding',
    'Secured Structure': 'GeneralBuilding',
  }[kind]
  if (!type) throw Error('Unsupported permit trade')
  if (kind.startsWith('Residential - ')) property.property_usage_type = 'Residential'
  if (kind === 'Residential - SFR') property.property_type = 'SingleFamily'
  if (kind === 'Residential - Duplex') property.property_type = 'Duplex'
  if (kind === 'Commercial Building') property.property_usage_type = 'Commercial'
  const status =
    {
      Issued: 'Permitted',
      Finaled: 'Completed',
      'Certificate of Completion Issued': 'Completed',
      'Certificate of Occupancy Issued': 'Completed',
      Hold: 'OnHold',
      Canceled: 'Cancelled',
    }[b.STATUS] || null
  const action =
    kind === 'Demolition'
      ? 'Remove'
      : /\b(REPLACE|REPLACED|REPLACEMENT)\b/.test(desc)
        ? 'Replacement'
        : /\bREPAIRS?\b/.test(desc)
          ? 'Repair'
          : /\bRENOVATION|\bREMODEL/.test(desc)
            ? 'Alteration'
            : /^NEW\b/.test(desc)
              ? 'New'
              : /\bADDITION\b/.test(desc)
                ? 'Addition'
                : null
  await entity('property', property, map)
  await entity('parcel', { parcel_identifier: a.PARCEL_NO }, map)
  await entity('normalized_address', site, map)
  const permit = await entity(
    'property_improvement',
    {
      permit_number: item.permit_number,
      permit_issue_date: item.issue_date,
      improvement_type: type,
      improvement_status: status,
      improvement_action: action,
      completion_date: null,
      contractor_type: null,
      is_owner_builder: null,
    },
    detail,
  )
  await link('property_improvement_has_source_http_request', permit, map)
  await link('property_has_property_improvement', 'property', permit)
  await link('parcel_has_property_improvement', 'parcel', permit)
  await link('property_improvement_has_address', permit, 'normalized_address')
  await link(
    'property_improvement_has_file',
    permit,
    await file('Clarke permit ' + item.permit_number, table, q2, detail, '_detail'),
  )
  await link(
    'property_improvement_has_file',
    permit,
    await file('Clarke permit map ' + item.permit_number, layer, q1, map, '_map'),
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
