const service = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/FEEDS/DCRA/FeatureServer/'
const layers = {
  2009: 12,
  2010: 11,
  2011: 10,
  2012: 7,
  2013: 6,
  2014: 5,
  2015: 25,
  2016: 24,
  2017: 37,
  2018: 9,
  2019: 8,
  2020: 2,
  2021: 3,
  2022: 14,
  2023: 15,
  2024: 16,
  2025: 17,
  2026: 18,
}
const types = "PERMIT_TYPE_NAME IN ('CONSTRUCTION','SUPPLEMENTAL','POST CARD')"
function endpoint(date) {
  const layer = layers[date.slice(0, 4)]
  if (!layer) throw Error('Outside published DC annual layers')
  return service + layer + '/query'
}
function validDate(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  return d
}
const next = (d) => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)
function range(start, end) {
  return types + " AND ISSUE_DATE >= DATE '" + start + "' AND ISSUE_DATE < DATE '" + next(end) + "'"
}
function listed(a) {
  if (
    !Number.isSafeInteger(a.ISSUE_DATE) ||
    typeof a.PERMIT_ID !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,60}$/i.test(a.PERMIT_ID) ||
    !['CONSTRUCTION', 'SUPPLEMENTAL', 'POST CARD'].includes(a.PERMIT_TYPE_NAME)
  )
    throw Error('Missing permit number, issue date or type')
  // ArcGIS DATE filters use the service's Eastern time. Older layers include evening times.
  // All supported years use US daylight time from the second March Sunday to the first November Sunday.
  const ms = a.ISSUE_DATE
  const year = new Date(ms).getUTCFullYear()
  const sunday = (month, day, hour) => {
    const t = Date.UTC(year, month, day, hour)
    return t + ((7 - new Date(t).getUTCDay()) % 7) * 86400000
  }
  const offset = ms >= sunday(2, 8, 7) && ms < sunday(10, 1, 6) ? 4 : 5
  const issue_date = new Date(ms - offset * 3600000).toISOString().slice(0, 10)
  return { request_identifier: a.PERMIT_ID, issue_date }
}
function selector(id, date) {
  return range(date, date) + " AND PERMIT_ID = '" + id + "'"
}
function permit(body, id, date) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  const a = body.features[0].attributes
  const r = listed(a)
  if (r.request_identifier !== id || r.issue_date !== date)
    throw invalidSourceRecord;
  return a
}

const text = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const streetTypes =
  'St Ave Rd Ct Pl Ter Dr Cir Blvd Ln Pkwy Way Aly Mews Sq Trl Hwy Row Walk Plz'.split(' ')
function address(raw, unit) {
  const full = text(raw).replace(/, */g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+) ([A-Z]+) (NE|NW|SE|SW)(?: (?:(?:#|UNIT |APT |STE |SUITE )\s*)?([A-Z0-9-]+))? (WASHINGTON) (DC) (\d{5})(?:-(\d{4}))?$/.exec(
      full,
    )
  if (
    !m ||
    /^(00000|99999)$/.test(m[8]) ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNDEFINED|NOT AVAILABLE|NOT ASSIGNED|NONE|NULL|VACANT|NO NAME|NO ADDRESS|N A|UNIT|APT|STE|PO BOX|NW|NE|SE|SW)\b/.test(
      m[2],
    )
  )
    throw invalidSourceRecord;
  const suffix = streetTypes.find((x) => x.toUpperCase() === m[3])
  if (!suffix) throw Error('Unknown street suffix')
  if (unit && m[5] && unit !== m[5]) throw invalidSourceRecord;
  const key = unit || m[5] || null
  if (!unit && m[5] && !/\d/.test(m[5]) && !/(?:#|UNIT |APT |STE |SUITE )/.test(full))
    throw invalidSourceRecord;
  if (
    key &&
    (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) ||
      /^(?:0+|N-A|NONE|NA|NULL|TBD|UNKNOWN|UNIT|APT|STE|SUITE|BLDG|NW|NE|SE|SW)$/.test(key))
  )
    throw invalidSourceRecord;
  // The address schema cannot represent a standalone cardinal as a street name.
  const name = m[2]
  if (/\b[NSEW]\b/.test(name)) throw Error('Unsupported cardinal in street name')
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: m[4],
    street_pre_directional_text: null,
    unit_identifier: key,
    city_name: m[6],
    state_code: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    route_number: null,
    country_code: 'US',
    county_name: 'District of Columbia',
  }
}

function output({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  const captures = new Map(input.captures.captures.map((c) => [c.name, c.request]))
  const source = (name) => 'source_http_request_' + name
  async function read(name, path) {
    const req = captures.get(name)
    if (
      !req ||
      req.url !== service + path ||
      req.method !== 'GET' ||
      !input.capture_documents?.[name]
    )
      throw Error('Missing or unexpected DC capture')
    const q = req.multiValueQueryString
    if (Object.values(q).some((v) => v.length !== 1) || q.f[0] !== 'json')
      throw Error('Malformed query')
    captures.delete(name)
    await writeJson(source(name), req)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
    return { q, body: JSON.parse(await readCapture(name)), req }
  }
  async function emit(type, value, page, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source(page))
    return name
  }
  function done() {
    if (
      captures.size ||
      new Set(input.captures.captures.map((c) => c.name)).size !== input.captures.captures.length
    )
      throw invalidSourceRecord;
  }
  async function file(page, name) {
    const req = input.captures.captures.find((c) => c.name === page).request
    const original_url =
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(
          ([k, v]) =>
            k +
            '=' +
            encodeURIComponent(v[0])
              .replace(/'/g, '%27')
              .replace(/\*/g, '%2A')
              .replace(/\(/g, '%28')
              .replace(/\)/g, '%29'),
        )
        .join('&')
    return emit('file', { name, original_url }, page, 'file_' + page)
  }
  return { link, emit, read, done, file }
}

function improvement(r, date) {
  const type = text(r.PERMIT_SUBTYPE_NAME),
    category = text(r.PERMIT_CATEGORY_NAME),
    work = text(r.DESC_OF_WORK)
  const status = text(r.APPLICATION_STATUS_NAME)
  if (
    ![
      'PERMIT ISSUED',
      'COMPLETED',
      'EXPIRED',
      'CANCELLED',
      'CANCELED',
      'REVOKED',
      'ISSUED',
      'CLOSED',
    ].includes(status)
  )
    throw invalidSourceRecord;
  const kinds = {
    BOILER: 'MechanicalHVAC',
    FENCE: 'Fencing',
    MECHANICAL: 'MechanicalHVAC',
    ELECTRICAL: 'Electrical',
    PLUMBING: 'Plumbing',
    'GAS FITTING': 'GasInstallation',
    DEMOLITION: 'Demolition',
    RAZE: 'Demolition',
    'SOLAR SYSTEM': 'Solar',
    ROOF: 'Roofing',
    ROOFING: 'Roofing',
    BUILDING: 'GeneralBuilding',
    'ADDITION ALTERATION REPAIR': 'BuildingAddition',
    ADDITION: 'BuildingAddition',
    'ALTERATION AND REPAIR': 'GeneralBuilding',
    'NEW BUILDING': 'GeneralBuilding',
    'FIRE ALARM': 'FireProtectionSystem',
    SPRINKLER: 'FireProtectionSystem',
  }
  let action = null
  if (['RAZE', 'DEMOLITION'].includes(type)) action = 'Remove'
  else if (type.startsWith('ADDITION')) action = 'Addition'
  else if (type === 'NEW BUILDING' || /^NEW (?:FENCE|BUILDING)\b/.test(work)) action = 'New'
  else if (type === 'FENCE' && /\bREPAIR\b/.test(work) && !/\bREPLAC/.test(work)) action = 'Repair'
  else if (type === 'ALTERATION AND REPAIR')
    action = /\bRESTORATION\b/.test(work) ? 'Repair' : 'Alteration'
  const result = {
    permit_number: r.PERMIT_ID,
    permit_issue_date: date,
    improvement_type:
      kinds[type] ||
      kinds[category] ||
      (type === 'PERMIT' && category === 'EXTENSION' ? 'AdministrativeApproval' : null),
    improvement_action: action,
    improvement_status: ['CANCELLED', 'CANCELED', 'REVOKED'].includes(status)
      ? 'Cancelled'
      : status === 'EXPIRED'
        ? null
        : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (r.FEES_PAID != null) {
    if (!Number.isFinite(r.FEES_PAID) || r.FEES_PAID < 0) throw Error('Invalid permit fee')
    result.fee = r.FEES_PAID
  }
  return result
}
async function mapPreparedRecord(ctx) {
  const out = output(ctx)
  const req = ctx.input.captures.captures[0]?.request
  const where = req?.multiValueQueryString?.where?.[0]
  const match = /ISSUE_DATE >= DATE '(\d{4}-\d\d-\d\d)'.+ AND PERMIT_ID = '([A-Z0-9.-]+)'$/i.exec(
    where,
  )
  if (!match || where !== selector(match[2], validDate(match[1])))
    throw Error('Invalid permit selector')
  const { body } = await out.read('permit', endpoint(match[1]).slice(service.length))
  const r = permit(body, match[2], match[1])
  const a = address(r.FULL_ADDRESS)
  if (
    /(?:^|\s)(?:APT|APARTMENT|SUITE|UNIT)\s*#?\s*([0-9][A-Z0-9-]*)\b/.test(text(r.DESC_OF_WORK))
  ) {
    const units = [
      ...text(r.DESC_OF_WORK).matchAll(
        /(?:^|\s)(?:APT|APARTMENT|SUITE|UNIT)\s*#?\s*([0-9][A-Z0-9-]*)\b/g,
      ),
    ]
    if (units.some((m) => m[1] !== a.unit_identifier))
      throw Error('Unresolved unit in work description')
  }
  if (
    (text(r.CITY) && text(r.CITY) !== a.city_name) ||
    (text(r.STATE) && text(r.STATE) !== a.state_code) ||
    (text(r.ZIPCODE) && text(r.ZIPCODE) !== a.postal_code)
  )
    throw Error('Conflicting permit location')
  const key = 'property_improvement'
  await out.emit('normalized_address', a, 'permit')
  await out.emit(key, improvement(r, match[1]), 'permit')
  await out.link('property_improvement_has_address', key, 'normalized_address')
  await out.link(
    'property_improvement_has_file',
    key,
    await out.file('permit', 'District of Columbia permit ' + r.PERMIT_ID),
  )
  if (text(r.SSL)) {
    if (typeof r.SSL !== 'string' || !/^[A-Z0-9 ]{8}\d{4}$/.test(r.SSL) || !/[1-9]/.test(r.SSL))
      throw Error('Ambiguous permit lot')
    const p = {
      parcel_identifier: r.SSL,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    if (text(r.ZONING) && !['N/A', 'NA', 'UNKNOWN'].includes(text(r.ZONING))) p.zoning = r.ZONING
    if (
      /\bEXISTING SINGLE[- ]FAMILY DETACHED (?:DWELLING|HOUSE|RESIDENCE)\b/.test(
        text(r.DESC_OF_WORK),
      )
    ) {
      p.property_usage_type = 'Residential'
      p.structure_form = 'SingleFamilyDetached'
    }
    await out.emit('parcel', { parcel_identifier: r.SSL }, 'permit')
    await out.emit('property', p, 'permit')
    await out.link('parcel_has_property_improvement', 'parcel', key)
    await out.link('property_has_property_improvement', 'property', key)
  }
  out.done()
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
