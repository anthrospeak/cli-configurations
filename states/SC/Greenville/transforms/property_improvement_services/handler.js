const url =
  'https://services.arcgis.com/s8BzdTejnTIG3ix6/arcgis/rest/services/BP_Join_CommercialCorridor/FeatureServer/0/query'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function windowFor(from, to) {
  if (date(from) > date(to)) throw invalidSourceRecord;
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "NewIssueDate >= DATE '" + from + "' AND NewIssueDate < DATE '" + next + "'"
}
function key(row) {
  // The City's NewIssueDate is Eastern local midnight, in milliseconds.
  const stamp = row.NewIssueDate
  if (
    !Number.isSafeInteger(stamp) ||
    stamp <= 0 ||
    ![14400000, 18000000].includes(stamp % 86400000) ||
    typeof row.PERMIT_NUM !== 'string' ||
    !/^\d{10}$/.test(row.PERMIT_NUM) ||
    !['BLDG', 'BLDC'].includes(row.PERMIT_TYPE)
  )
    throw invalidSourceRecord;
  return { permit_number: row.PERMIT_NUM, issued: new Date(stamp).toISOString().slice(0, 10) }
}
function filter(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,permit_number' ||
    typeof row.permit_number !== 'string' ||
    !/^\d{10}$/.test(row.permit_number)
  )
    throw invalidSourceRecord;
  return windowFor(row.issued, row.issued) + " AND PERMIT_NUM = '" + row.permit_number + "'"
}
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const absent =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|ADDRESS UNKNOWN|UNDETERMINED|NOT PROVIDED|MISSING|NOT ON FILE|TBA|PENDING|NOT APPLICABLE|UNDEFINED|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|ADDRESS PENDING)\b/
function address(line, unit) {
  const text = clean(line).toUpperCase()
  const words = text.split(' ')
  const number = words.shift()
  const pre = words.length >= 3 && /^(?:N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const last = words.pop()
  const suffix =
    {
      WY: 'Way',
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
    }[last] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz'
      .split(' ')
      .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX)\b|\b(?:ST|RD|DR|CT|AVE|LN|BLVD) \d+\b/.test(name) ||
    absent.test(text) ||
    (unit != null && (absent.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Greenville',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const r = captures[0]?.request
  const data = JSON.parse(await readCapture('permit'))
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    r.method !== 'GET' ||
    r.url !== url ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  const id = key(row)
  const query = r.multiValueQueryString
  if (
    query.where.join() !== filter(id) ||
    query.outFields.join() !== '*' ||
    !['IS', 'CL'].includes(row.BP_STATUS)
  )
    throw invalidSourceRecord;
  const street = clean(row.STREETADDRESS).toUpperCase()
  const unit = clean(row.UNITNUM ?? '').toUpperCase()
  const full = clean(row.PERMIT_LOCATION).toUpperCase()
  if (full !== clean(street + ' ' + unit) || (!unit && /\b(?:BLDG|UNIT|STE|APT)$/.test(street)))
    throw invalidSourceRecord;
  if (unit && !/^#?[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) throw invalidSourceRecord;
  // Some records have an explicit building number in the comments that
  // disagrees with BLDG in the location. Do not collapse buildings to units.
  const building = street.endsWith(' BLDG')
  const noted = /^\s*(?:BUILDING|BLDG)\s+#?([A-Z]|\d+)\b/i.exec(row.PERMIT_COMMENTS ?? '')
  if (building && noted && noted[1].toUpperCase() !== unit) throw invalidSourceRecord;
  const site = address(street.replace(/ (?:BLDG|UNIT|STE|APT)$/, ''), unit ? unit.replace(/^#/, '') : null)
  if (building) site.unit_identifier = 'BLDG ' + unit
  const application = String(row.APPLICDATE)
  if (!/^\d{8}$/.test(application)) throw Error('Missing application date')
  const received = date(application.slice(0, 4) + '-' + application.slice(4, 6) + '-' + application.slice(6))
  if (received > id.issued) throw invalidSourceRecord;
  const kind = clean(row.APPLIC_DESCRIPTION)
  let type
  if (/^RESIDENTIAL, NEW\b/.test(kind)) type = 'ResidentialConstruction'
  else if (/^COMMERCIAL, NEW\b/.test(kind)) type = 'CommercialConstruction'
  else if (kind === 'SITE APPLICATION - RESIDENTIAL') type = 'SiteDevelopment'
  else if (kind === 'BUILDING LESS THAN 200 SQUARE FEET') type = 'GeneralBuilding'
  else throw Error('Unrecognized permit description')
  const company = clean(row.CONTRACTOR_NAME ?? '')
  // A closed permit alone does not establish completion of work. The
  // valuation is not a permit fee and contractor ZIP is not a site ZIP.
  const permit = {
    permit_number: id.permit_number,
    application_received_date: received,
    permit_issue_date: id.issued,
    improvement_type: type,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (/, NEW\b/.test(kind)) permit.improvement_action = 'New'
  if (/^HOME ?OWNER$/i.test(company)) permit.is_owner_builder = true
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', r)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', permit)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (/\b(?:LLC|INC|CORP|CORPORATION|LLP|LTD|COMPANY)\.?(?:, THE)?$/i.test(company)) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
