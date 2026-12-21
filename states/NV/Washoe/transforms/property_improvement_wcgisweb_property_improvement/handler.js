const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/AssessorPermits/MapServer/0/query'
const fields = ['OBJECTID', 'APN', 'permit_num', 'issue_dt']
function identity(a) {
  if (
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    !Number.isInteger(a.APN) ||
    a.APN < 1 ||
    a.APN > 99999999 ||
    typeof a.permit_num !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 .\/-]*$/i.test(a.permit_num) ||
    !/\d/.test(a.permit_num) ||
    !Number.isSafeInteger(a.issue_dt) ||
    a.issue_dt % 86400000 ||
    a.issue_dt <= 0 ||
    a.issue_dt > Date.now()
  )
    throw invalidSourceRecord;
  return {
    OBJECTID: String(a.OBJECTID),
    APN: String(a.APN),
    permit_num: a.permit_num,
    issue_dt: a.issue_dt,
  }
}
function permitQuery(row) {
  const where =
    'OBJECTID=' +
    row.OBJECTID +
    ' AND APN=' +
    row.APN +
    " AND permit_num='" +
    row.permit_num +
    "' AND cd='PERMIT' AND issue_dt='" +
    new Date(row.issue_dt).toISOString().slice(0, 10) +
    "'"
  return { where: [where], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function permit(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  identity(a)
  if (a.cd !== 'PERMIT' || !a.site?.trim() || !a.permit_dscr?.trim())
    throw invalidSourceRecord;
  return a
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:UNKNOWN|N\/A|NONE|TBD|NULL|NOT AVAILABLE|_?UNSPECIFIED|VACANT|NO ADDRESS|UNASSIGNED|UNDESIGNATED|PRIVATE|UNK|ADDRESS UNKNOWN|0+)$/i
const direction = /^(?:N|S|W|E|NW|NE|SW|SE)$/
const suffixes =
  'ST RD LN DR PL ROW CIR CT AVE WAY TER HWY TRL LOOP PKWY BLVD SQ PT PLZ VW RUN PASS CV PATH ALY HTS XING RDG PARK GLN'.split(
    ' ',
  )
function address(raw, city, zip) {
  let line = clean(raw)
  const unit = /(?:\s+(?:UNIT|STE|APT|SUITE)\s+|\s*#\s*)([A-Z0-9-]+)$/.exec(line)
  if (unit) line = line.slice(0, unit.index).trim()
  if (
    /[#,;&/]|(?:^| )(?:UNIT|STE|APT|SUITE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NOT AVAILABLE|VACANT|TBD|UNK|NULL|NONE)(?: |$)/.test(
      line,
    ) ||
    missing.test(unit?.[1] ?? '')
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Invalid street number')
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes.includes(words.at(-1)) ? words.pop() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    direction.test(name) ||
    /\s\d+$/.test(name) ||
    /^P\.?O\.? BOX\b/.test(name) ||
    suffixes.includes(name)
  )
    throw Error('Missing or ambiguous street')
  if (city && (!/^[A-Z .'-]+$/.test(city) || missing.test(city))) throw Error('Invalid situs city')
  if (zip && !/^89\d{3}$/.test(zip)) throw Error('Invalid situs ZIP')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Washoe',
    state_code: 'NV',
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let seq = 0,
    expected = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function evidence(name, query) {
    const entries = captures.filter((c) => c.name === name)
    const req = entries[0]?.request,
      q = req?.multiValueQueryString
    if (
      entries.length !== 1 ||
      !input.capture_documents[name] ||
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected Washoe request')
    expected++
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, entity, key = type, refs = ['permit']) {
    await writeJson(key, entity)
    for (const ref of refs)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
    return key
  }

  const a = permit(JSON.parse(await readCapture('permit')))
  const row = identity(a)
  await evidence('permit', permitQuery(row))
  if (expected !== captures.length) throw invalidSourceRecord;
  const site = address(a.site)
  const desc = clean(a.permit_dscr)
  if (/\b(?:MULTIPLE PARCELS|ALL BUILDINGS|ALL PARCELS|THRU)\b/.test(desc))
    throw Error('Permit may cover multiple sites')
  const status = clean(a.permit_status_cd)
  const mapped = {
    ISSUED: 'Permitted',
    FINAL: 'Completed',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
    CANCELED: 'Cancelled',
  }
  if (status && !Object.hasOwn(mapped, status)) throw Error('Unrecognized permit status')
  const date = (ms) => {
    if (ms == null || ms <= Date.UTC(1900, 0, 1)) return null
    if (!Number.isSafeInteger(ms) || ms % 86400000 || ms > Date.now()) throw invalidSourceRecord;
    return new Date(ms).toISOString().slice(0, 10)
  }
  const detail = {
    permit_number: row.permit_num,
    permit_issue_date: date(row.issue_dt),
    improvement_type: null,
    improvement_status: mapped[status] ?? 'Permitted',
    contractor_type: null,
    completion_date: null,
  }
  const submitted = date(a.submit_dt)
  if (submitted) {
    if (submitted > detail.permit_issue_date) throw Error('Application after issue')
    detail.application_received_date = submitted
  }
  const final = date(a.final_dt)
  if (final && final < detail.permit_issue_date) throw Error('Final date before issue')
  if (final && detail.improvement_status === 'Completed') detail.completion_date = final
  if (/^(?:SFR\b|CONDO\b|NEW .*RESIDENCE\b)/.test(desc))
    detail.improvement_type = 'ResidentialConstruction'
  else if (/^SPA\b/.test(desc)) detail.improvement_type = 'PoolSpaInstallation'
  else if (/^FENCE\b/.test(desc)) detail.improvement_type = 'Fencing'
  else if (/^DEMOLITION\b/.test(desc)) detail.improvement_type = 'Demolition'
  else if (/\bSOLAR SYSTEM\b/.test(desc)) detail.improvement_type = 'Solar'
  else if (/\b(?:REROOF|RE-ROOF|ROOFING)\b/.test(desc)) detail.improvement_type = 'Roofing'
  if (/^NEW |^SFR; (?:REPEAT )?PLAN |^INSTALL NEW /.test(desc)) detail.improvement_action = 'New'
  else if (/^REPAIR\b/.test(desc)) detail.improvement_action = 'Repair'
  else if (/^DEMOLITION\b/.test(desc)) detail.improvement_action = 'Remove'
  const id = row.APN.padStart(8, '0')
  await emit('property_improvement', detail)
  await emit('normalized_address', site)
  await emit('parcel', { parcel_identifier: id })
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  const original_url =
    url +
    '?' +
    Object.entries(permitQuery(row))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
  await emit('file', { name: 'Washoe permit ' + row.permit_num, original_url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (clean(a.contractor_name) && / (?:INC|LLC|CORP|LTD|LP)\.?$/.test(clean(a.contractor_name))) {
    await emit('company', { name: a.contractor_name.trim(), sunbiz_document_number: null })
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
