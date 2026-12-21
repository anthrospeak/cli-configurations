// Nashua dbo.BuildingPermits is the underlying table, without the spatial
// view's card joins. NAS_IssueStatusDate is a UTC calendar date.
const source = 'permits'
const url =
  'https://services1.arcgis.com/WwJAqA4K2ienzdKW/arcgis/rest/services/Bldg_Permits/FeatureServer/1/query'
const fields =
  'ProjectNumber,SpecificLocation,PermitType,ImprovementTypeDesc,Status,NAS_IssueStatusDate,Issue_Year'
const key = 'ProjectNumber'
const valid = (id) => typeof id === 'string' && /^\d{2}-\d{1,8}(?:-\d{1,4})?$/.test(id)
function date(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(a) {
  const ms = a?.NAS_IssueStatusDate
  if (!Number.isSafeInteger(ms) || ms % 86400000 !== 0 || ms < 946684800000 || ms > 4102358400000)
    return null
  const s = new Date(ms).toISOString().slice(0, 10)
  return a.Issue_Year === Number(s.slice(0, 4)) ? s : null
}
function windowFilter(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return "NAS_IssueStatusDate >= DATE '" + from + "' AND NAS_IssueStatusDate < DATE '" + next + "'"
}
function select(id, issued) {
  return {
    where: ["ProjectNumber='" + id + "' AND " + windowFilter(issued, issued)],
    returnGeometry: ['false'],
  }
}
function identity(a, id, issued) {
  return date(issued) && day(a) === issued && a.ProjectNumber === id
}
function request(id, issued) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      ...select(id, issued),
      outFields: [fields],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  return (
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join() &&
    identity(a, id, issued)
  )
}
const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '')
const suffixes =
  'Ave Blvd Cir Ct Dr Ext Grv Hl Hwy Ln Loop Park Path Pkwy Pl Rd Rdg Run Sq St Ter Tpke Trl Way Xing Cres Cmn Cv Pt Walk Gln Hts Vw Lndg'.split(
    ' ',
  )
const aliases = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TURNPIKE: 'Tpke',
  TRAIL: 'Trl',
}
const placeholder =
  /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|NOT ASSIGNED|N A|NA|VACANT|MULTIPLE|VARIOUS|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|TEST|UNDEFINED|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
function address(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) return null
  const line = clean(raw)
  if (placeholder.test(line)) return null
  const marker = / (?:U-|# ?|(?:UNIT|SUITE|STE|APT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const unit = marker.exec(line)?.[1] ?? null
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^0+$/.test(unit)) return null
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const type = words.pop()
  const suffix = aliases[type] || suffixes.find((s) => s.toUpperCase() === type)
  const name = words.join(' ')
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|LOT|STE|SUITE|BLDG|BOX|PO|TRLR|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    return null
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Hillsborough',
    state_code: 'NH',
    country_code: 'US',
  }
}
function matches(actual, expected, sourceUrl) {
  if (!actual || actual.method !== 'GET' || actual.url !== url || Object.keys(actual).length !== 3)
    return false
  const q = actual.multiValueQueryString,
    v = expected.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(v).length ||
    !Object.keys(v).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[k][0])
  )
    return false
  const encoded = Object.entries(q)
    .map(
      ([k, [value]]) =>
        k + '=' + encodeURIComponent(value).replace(/'/g, '%27').replace(/%20/g, '+'),
    )
    .join('&')
  return sourceUrl === url + '?' + encoded
}
export async function handler(ctx) {
  const { input, block, reject, skip, retry, readCapture, writeJson, writeRelationship, map } = ctx
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const c = archive.captures[0]
  if (archive.captures.length !== 1 || c?.name !== source || c.type !== 'json')
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.[source]) return block('EMBED_CAPTURES_REQUIRED')
  const raw = await readCapture(source)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const a = data?.features?.[0]?.attributes,
    id = a?.[key],
    issued = day(a)
  if (
    !exact(data, id, issued) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    !matches(c.request, request(id, issued), archive.sourceUrl)
  )
    return reject('EVIDENCE_CONFLICT')
  const site = address(a[siteField])
  if (a[siteField] == null || a[siteField] === '') return skip('NO_SITUS')
  if (!site) return reject('AMBIGUOUS_SITUS')
  const result = verify(a, data, site)
  if (result.invalid) return reject('INVALID_RECORD')
  if (result.empty) return skip('NO_GROUP_EVIDENCE')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, value, trace = {}, name = type) {
    for (const [field, attr] of Object.entries(trace))
      if (value[field] != null)
        map(source, ['features', 0, 'attributes', attr], { entity: name, field })
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )
  const trace = {}
  for (const field of Object.keys(site))
    if (field.startsWith('street_') || field === 'unit_identifier') trace[field] = siteField
  if (site.municipality_name) trace.municipality_name = 'Town'
  await entity('normalized_address', site, trace)
  await entity('file', { name: label + ' ' + id, original_url: archive.sourceUrl })
  await publish(result, entity, link, map)
}
const siteField = 'SpecificLocation'
const label = 'Nashua building permit'
function verify(a) {
  const issued = day(a)
  if (issued > new Date().toISOString().slice(0, 10) || !clean(a.Status) || !clean(a.PermitType))
    return { invalid: true }
  const desc = clean(a.ImprovementTypeDesc)
  const types = [
    [/\bMECHANICAL\b/, 'MechanicalHVAC'],
    [/\bELECTRICAL\b/, 'Electrical'],
    [/\bPLUMBING\b/, 'Plumbing'],
    [/\bDEMOLITION\b/, 'Demolition'],
    [/\bSOLAR\b/, 'Solar'],
    [/\bROOF(?:ING)?\b/, 'Roofing'],
    [/\bFENCE\b/, 'Fencing'],
    [/\bADDITION\b/, 'BuildingAddition'],
  ].filter(([rx]) => rx.test(desc))
  const actions = [
    [/\bNEW\b/, 'New'],
    [/\bREPLACEMENT\b/, 'Replacement'],
    [/\bREPAIR\b/, 'Repair'],
    [/\bADDITION\b/, 'Addition'],
    [/\bALTERATION\b/, 'Alteration'],
    [/\bDEMOLITION\b/, 'Remove'],
  ].filter(([rx]) => rx.test(desc))
  const kind =
    types.length === 1 ? types[0][1] : a.PermitType === 'Building' ? 'GeneralBuilding' : null
  return {
    improvement: {
      permit_number: a.ProjectNumber,
      permit_issue_date: issued,
      improvement_status: a.Status === 'I' ? 'Permitted' : null,
      improvement_type: kind,
      improvement_action: actions.length === 1 ? actions[0][1] : null,
      contractor_type: null,
      completion_date: null,
    },
  }
}
async function publish({ improvement }, entity, link) {
  await entity('property_improvement', improvement, {
    permit_number: key,
    permit_issue_date: 'NAS_IssueStatusDate',
    improvement_type:
      improvement.improvement_type === 'GeneralBuilding' ? 'PermitType' : 'ImprovementTypeDesc',
    improvement_action: 'ImprovementTypeDesc',
    improvement_status: 'Status',
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
}
