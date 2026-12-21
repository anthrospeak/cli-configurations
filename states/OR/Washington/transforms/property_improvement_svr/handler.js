const layer =
  'https://svr.tigardmaps.com/arcgis/rest/services/MapApplications/TigardMaps_Permitting/MapServer/1/query'
const identifier = /^[A-Z]{2,8}\d{4}-\d{3,8}$/
const day = 86400000
function valid(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    d >= '2007-01-01' &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  )
}
// The map returns UTC epoch milliseconds, including issue times late in the local day.
// Pacific midnight uses daylight time after the second Sunday in March through the first Sunday in November.
function midnight(t) {
  const y = new Date(t).getUTCFullYear()
  function sunday(m) {
    const first = Date.UTC(y, m, 1)
    return first + day * ((7 - new Date(first).getUTCDay()) % 7)
  }
  return t + 3600000 * (t > sunday(2) + day && t <= sunday(10) ? 7 : 8)
}
function issueDay(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1))
    throw invalidSourceRecord;
  const t = Math.floor(ms / day) * day
  return new Date(ms < midnight(t) ? t - day : t).toISOString().slice(0, 10)
}
function where(date, id) {
  const t = Date.parse(date)
  const stamp = (v) =>
    "TIMESTAMP '" +
    new Date(midnight(v)).toISOString().slice(0, 19).replace('T', ' ') +
    "'"
  return (
    'ISSUE_DATE >= ' +
    stamp(t) +
    ' AND ISSUE_DATE < ' +
    stamp(t + day) +
    (id ? " AND ALTID = '" + id + "'" : '')
  )
}
function records(json) {
  if (json.error || json.exceededTransferLimit || !Array.isArray(json.features))
    throw invalidSourceRecord;
  const ids = new Set()
  return json.features.map((f) => {
    const r = f.attributes
    if (
      !r ||
      typeof r.ALTID !== 'string' ||
      !identifier.test(r.ALTID) ||
      ids.has(r.ALTID)
    )
      throw Error('Missing or duplicate permit number')
    ids.add(r.ALTID)
    return r
  })
}
function site(row) {
  const line = String(row.ADDRESS || '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ ,/g, ',')
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:# ?|UNIT |APT |STE |SUITE )?([A-Z0-9-]+))?, ([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    /^(?:RD|LN|CT|ST|DR|AVE|BLVD|TER|WAY|PL|CIR|PKWY|LOOP|HWY|TRL)$/.test(
      m[6],
    ) ||
    /^9{5,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /\b(?:UNKNOWN|UNK|NA|NOT AVAILABLE|NOT APPLICABLE|NO SITUS|PENDING|INVALID|UNDETERMINED|NULL|NONE|TBD|UNASSIGNED|REDACTED|UNNAMED|NO ADDRESS|VACANT|WITHHELD|UNAVAILABLE|PO BOX|UNINCORPORATED|APT|UNIT|STE|SUITE|XXX+)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /^[-0]+$/.test(m[6])
  )
    throw invalidSourceRecord;
  const [
    ,
    street_number,
    pre,
    street_name,
    suffix,
    post,
    unit,
    city_name,
    postal_code,
    plus,
  ] = m
  return {
    street_number,
    street_name,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name,
    state_code: 'OR',
    postal_code,
    plus_four_postal_code: plus || null,
    route_number: null,
    country_code: 'US',
    county_name: 'Washington',
  }
}
function checked(json, id, date) {
  const rows = records(json)
  const r = rows[0]
  if (
    rows.length !== 1 ||
    r.ALTID !== id ||
    r.CASE_STATUS !== 'Permit Issued' ||
    issueDay(r.ISSUE_DATE) !== date ||
    !r.CASE_TYPE
  )
    throw invalidSourceRecord;
  if (r.PARCELNUM && !/^\d[NS]\d[A-Z0-9]{9}$/.test(r.PARCELNUM))
    throw Error('Ambiguous permit parcel')
  site(r)
  return r
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const id = input.captures.request_identifier
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== layer ||
    !identifier.test(id)
  )
    throw invalidSourceRecord;
  const json = JSON.parse(await readCapture('permit'))
  const date = issueDay(json.features?.[0]?.attributes?.ISSUE_DATE)
  const r = checked(json, id, date)
  const q = req.multiValueQueryString
  if (
    q?.where?.length !== 1 ||
    q.where[0] !== where(date, id) ||
    q.outFields?.[0] !== '*' ||
    q.returnGeometry?.[0] !== 'false' ||
    q.f?.[0] !== 'json' ||
    Object.keys(q).length !== 4
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.permit,
  )
  async function entity(key, data) {
    await writeJson(key, data)
    await link(key + '_has_source_http_request', key, source)
  }
  const type =
    {
      Electrical: 'Electrical',
      'Electrical Limited Energy': 'Electrical',
      Mechanical: 'MechanicalHVAC',
      Commercial: 'CommercialConstruction',
      Residential: 'ResidentialConstruction',
      Plumbing: 'Plumbing',
      'Fire Protection System': 'FireProtectionSystem',
      Demolition: 'Demolition',
      Solar: 'Solar',
    }[r.CASE_TYPE] || 'GeneralBuilding'
  // Keep the structured use class unless the work explicitly specifies a replacement.
  const action =
    r.USE_TYPE === 'Alteration' &&
    !/\b(?:alter\w*|add\w*|new|repair\w*|relocat\w*)\b/i.test(
      r.DESCRIPTION || '',
    ) &&
    /\b(?:replacement|change[ -]?out|replace)\b/i.test(r.DESCRIPTION || '')
      ? 'Replacement'
      : {
          'New Construction': 'New',
          Addition: 'Addition',
          Alteration: 'Alteration',
          Repair: 'Repair',
          Replacement: 'Replacement',
          Demolition: 'Remove',
        }[r.USE_TYPE] || null
  await entity('property_improvement', {
    permit_number: id,
    improvement_type: type,
    improvement_action: action,
    improvement_status: 'Permitted',
    permit_issue_date: date,
    completion_date: null,
    contractor_type: null,
  })
  await entity('normalized_address', site(r))
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  if (r.PARCELNUM) {
    await entity('parcel', { parcel_identifier: r.PARCELNUM })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
  }
  const file = {
    name: 'City of Tigard building permit ' + id,
    document_type: 'BuildingPermit',
  }
  if (
    /^https:\/\/tigardor-energovweb\.tylerhost\.net\/apps\/SelfService#\/permit\/[A-F0-9-]{36}$/i.test(
      r.ACA_LINK,
    )
  )
    file.original_url = r.ACA_LINK
  await entity('file', file)
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
