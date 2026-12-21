const url =
  'https://arc.columbus.gov/arcgis/rest/services/Schemas/BuildingZoning/MapServer/5/query'
function key(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    row.B1_PER_GROUP !== 'Building' ||
    typeof row.B1_ALT_ID !== 'string' ||
    !/^[A-Z0-9-]{1,30}$/.test(row.B1_ALT_ID) ||
    typeof row.B1_PARCEL_NBR !== 'string' ||
    !/^010\d{6}$/.test(row.B1_PARCEL_NBR) ||
    !Number.isSafeInteger(row.ISSUED_DT)
  )
    throw invalidSourceRecord;
  // This layer stores issue dates at local midnight in Ohio.
  const dt = new Date(row.ISSUED_DT)
  if (
    ![4, 5].includes(dt.getUTCHours()) ||
    row.ISSUED_DT % 3600000 ||
    dt.getUTCFullYear() !== row.ISSUED_YEAR
  )
    throw invalidSourceRecord;
  return {
    object_id: String(row.OBJECTID),
    permit_number: row.B1_ALT_ID,
    issue_date: dt.toISOString().slice(0, 10),
  }
}
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, zip) {
  const text = tidy(line).toUpperCase().replace(/\./g, '')
  const parts =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT|UNIT|SUITE|STE|#) *([A-Z0-9-]+))?$/.exec(
      text,
    )
  if (
    !parts ||
    !/^[0-9]{5}(?:-\d{4})?$/.test(zip) ||
    /^0{5}/.test(zip) ||
    !/^[A-Z0-9]/.test(parts[2]) ||
    !/([A-Z])/.test(parts[2]) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|NO ADDRESS|TBD|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|NA)\b/.test(
      text,
    ) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR)\b|\b\d+\b/.test(parts[2])
  )
    throw invalidSourceRecord;
  const words = parts[2].split(' ')
  const dir = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words[words.length - 1]) ? words.pop() : null
  const last = words[words.length - 1]
  const suffix =
    {
      BL: 'BLVD',
      AV: 'AVE',
      BOULEVARD: 'BLVD',
      AVENUE: 'AVE',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  const hasSuffix =
    words.length > 1 &&
    /^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  if (hasSuffix) words.pop()
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || !/[A-Z]/.test(words.join('')))
    throw Error('Unclear street name')
  return {
    street_number: parts[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    unit_identifier: parts[3] || null,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.split('-')[1] || null,
    city_name: null,
    state_code: 'OH',
    country_code: 'US',
    county_name: 'Franklin',
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const s of sources)
      await link(type + '_has_source_http_request', name, source(s))
  }
  const captures = input.captures.captures
  if (new Set(captures.map((c) => c.name)).size !== captures.length)
    throw invalidSourceRecord;
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc)
      await link('source_http_request_has_source_document', source(name), doc)
  }

  if (captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const { request } = captures[0]
  const data = JSON.parse(await readCapture('permit'))
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  const { object_id, permit_number, issue_date } = key(r)
  const where =
    'OBJECTID = ' +
    object_id +
    " AND B1_ALT_ID = '" +
    permit_number +
    "' AND ISSUED_DT = DATE '" +
    issue_date +
    "'"
  if (
    request.method !== 'GET' ||
    request.url !== url ||
    request.multiValueQueryString.where.join() !== where
  )
    throw Error('Permit selector conflict')
  const site = address(r.SITE_ADDRESS, tidy(r.B1_SITUS_ZIP))
  const cat = tidy(r.B1_PER_CATEGORY)
  const improvement_type =
    {
      Electrical: 'Electrical',
      Plumbing: 'Plumbing',
      Mechanical: 'MechanicalHVAC',
      Demolition: 'Demolition',
      Roofing: 'Roofing',
      Fire: 'FireProtectionSystem',
      Pool: 'PoolSpaInstallation',
      Addition: 'BuildingAddition',
    }[cat] ||
    (/^1,2,3 Family/.test(r.B1_PER_TYPE)
      ? 'ResidentialConstruction'
      : /^Commercial/.test(r.B1_PER_TYPE)
        ? 'CommercialConstruction'
        : 'GeneralBuilding')
  const status = tidy(r.PERMIT_STATUS)
  const improvement_status =
    {
      'Final Inspection Approved': 'Completed',
      'Permit Issued': 'Permitted',
      Cancelled: 'Cancelled',
      Canceled: 'Cancelled',
      'On Hold': 'OnHold',
      Closed: 'Completed',
    }[status] || null
  const item = {
    permit_number,
    permit_issue_date: issue_date,
    improvement_type,
    improvement_status,
    contractor_type: null,
    completion_date: null,
  }
  if (
    ['Final Inspection Approved', 'Closed'].includes(status) &&
    r.LAST_STATUS_DT != null
  ) {
    if (
      !Number.isSafeInteger(r.LAST_STATUS_DT) ||
      r.LAST_STATUS_DT < r.ISSUED_DT ||
      ![4, 5].includes(new Date(r.LAST_STATUS_DT).getUTCHours()) ||
      r.LAST_STATUS_DT % 3600000
    )
      throw invalidSourceRecord;
    item[status === 'Closed' ? 'permit_close_date' : 'final_inspection_date'] =
      new Date(r.LAST_STATUS_DT).toISOString().slice(0, 10)
  }
  if (['Addition', 'Repair', 'Alteration', 'Replacement', 'New'].includes(cat))
    item.improvement_action = cat
  await emit('property_improvement', 'property_improvement', item, 'permit')
  await emit('normalized_address', 'normalized_address', site, 'permit')
  await emit(
    'parcel',
    'parcel',
    {
      parcel_identifier:
        r.B1_PARCEL_NBR.slice(0, 3) + '-' + r.B1_PARCEL_NBR.slice(3),
    },
    'permit',
  )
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
