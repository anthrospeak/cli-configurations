const endpoint =
  'https://services3.arcgis.com/hPs600I3X0RTaaaq/arcgis/rest/services/Accela_Building_Permits/FeatureServer/0/query'
// The public view exposes Accela calendar dates as UTC midnight milliseconds.
function date(value) {
  if (!Number.isSafeInteger(value) || value % 86400000 !== 0 || value <= 0)
    throw Error('Missing or invalid permit date')
  return new Date(value).toISOString().slice(0, 10)
}
function identity(a) {
  if (
    !Number.isSafeInteger(a?.OBJECTID) ||
    a.OBJECTID < 1 ||
    typeof a.casenumber !== 'string' ||
    !/^[A-Z0-9-]+$/.test(a.casenumber)
  )
    throw Error('Invalid permit identifier')
  return {
    request_identifier: String(a.OBJECTID),
    permit_number: a.casenumber,
    issued: date(a.permitissued),
  }
}
function detail(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const key = identity(a)
  const m = /^(.+) (ANAHEIM), CA (92\d{3})(?:-(\d{4}))?$/.exec(
    a.address?.trim().toUpperCase().replace(/\s+/g, ' '),
  )
  if (!m) throw Error('Missing or ambiguous permit site')
  const address = street(m[1], m[2], m[3])
  address.plus_four_postal_code = m[4] ?? null
  if (typeof a.parcel !== 'string' || !/^\d{8}$/.test(a.parcel) || /^0+$/.test(a.parcel))
    throw invalidSourceRecord;
  const applied = a.applicationreceived == null ? null : date(a.applicationreceived)
  const final = a.permitfinalized == null ? null : date(a.permitfinalized)
  if (
    (applied && applied > key.issued) ||
    (final && final < key.issued) ||
    !['Issued', 'Finaled'].includes(a.casestatus) ||
    (a.casestatus === 'Finaled') !== Boolean(final)
  )
    throw Error('Unconfirmed issuance or inconsistent permit dates')
  return { a, key, address, applied, final }
}
function predicate(key) {
  return (
    'OBJECTID=' +
    key.request_identifier +
    " AND casenumber='" +
    key.permit_number +
    "' AND permitissued=DATE '" +
    key.issued +
    "'"
  )
}

function street(raw, city, zip = null) {
  const line = raw.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = /^([1-9]\d*) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|SITUS|ADDRESS|PENDING|UNNAMED|UNDETERMINED|NOT ASSIGNED|NO STREET|NO NAME|NA|PO BOX|MULTIPLE|VARIOUS|TEST)\b/.test(
      match[2],
    ) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG)\b/.test(match[2]) ||
    /^(?:NONE|NA|UNKNOWN|0+)$/.test(match[3])
  )
    throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row Walk Park'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix && parts.length > 1) parts.pop()
  else throw Error('Unrecognized street suffix or unmarked unit')
  if (parts.some((p) => direction.test(p) || !/[A-Z]/.test(p)))
    throw Error('Ambiguous street or unit')
  return {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: city,
    street_number: match[1],
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    postal_code: zip,
    plus_four_postal_code: null,
    unit_identifier: match[3] ?? null,
    route_number: null,
  }
}

function work(a) {
  const text = [a.typeofwork, a.description].join(' ')
  const categories = [
    [/photovoltaic|\bsolar\b/i, 'Solar'],
    [/pool and \/ or spa|new pool|swimming pool/i, 'PoolSpaInstallation'],
    [/\bre-?roof|\broofing/i, 'Roofing'],
    [/\bmechanical:|\bhvac\b|\bfurnace\b/i, 'MechanicalHVAC'],
    [/\bplumbing:/i, 'Plumbing'],
    [/\belectrical:/i, 'Electrical'],
    [/\bfire sprinkler/i, 'FireProtectionSystem'],
    [/^demolition\b/i, 'Demolition'],
    [/^residential remodel/i, 'ResidentialConstruction'],
    [/^commercial (?:remodel|construction)/i, 'CommercialConstruction'],
  ]
  const type = categories.find(([re]) => re.test(text))?.[1] ?? 'GeneralBuilding'
  let action = null
  if (/^new\b/i.test(a.typeofwork)) action = 'New'
  else if (/remodel|tenant improvement/i.test(a.typeofwork)) action = 'Alteration'
  else if (/tear off and install|\bchangeout\b|remove and (?:re)?install|\breplace\b/i.test(text))
    action = 'Replacement'
  else if (/^demolition/i.test(a.typeofwork)) action = 'Remove'
  else if (/^repair\b/i.test(a.typeofwork)) action = 'Repair'
  else if (/^addition\b/i.test(a.typeofwork)) action = 'Addition'
  return { improvement_type: type, improvement_action: action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name, url) {
    const c = input.captures.captures.filter((c) => c.name === name)
    if (c.length !== 1 || c[0].request?.method !== 'GET' || c[0].request.url !== url)
      throw Error('Incorrect source request')
    const key = 'source_http_request_' + name
    await writeJson(key, c[0].request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return c[0].request.multiValueQueryString
  }

  const query = await source('permit', endpoint)
  const { a, key, address, applied, final } = detail(JSON.parse(await readCapture('permit')))
  if (query.where?.length !== 1 || query.where[0] !== predicate(key))
    throw Error('Mismatched permit query')
  const evidence = 'source_http_request_permit'
  async function entity(name, fields) {
    await writeJson(name, fields)
    await link(name + '_has_source_http_request', name, evidence)
  }
  await entity('normalized_address', address)
  await entity('parcel', { parcel_identifier: a.parcel })
  const usage = /^Residential\b/i.test(a.comres)
    ? 'Residential'
    : /^Commercial\b/i.test(a.comres)
      ? 'Commercial'
      : null
  await entity('property', {
    parcel_identifier: a.parcel,
    ...(usage && { property_usage_type: usage }),
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await entity('property_improvement', {
    permit_number: key.permit_number,
    permit_issue_date: key.issued,
    application_received_date: applied,
    permit_close_date: final,
    completion_date: null,
    improvement_status: final ? 'Completed' : 'Permitted',
    contractor_type: null,
    is_owner_builder: a.ownerbuilder === 'Yes' ? true : a.ownerbuilder === 'No' ? false : null,
    ...work(a),
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('file', {
    name: 'Anaheim building permit ' + a.casenumber,
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?where=' +
      encodeURIComponent(query.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const contractor = a.contractorsname?.trim().replace(/&amp;/gi, '&')
  // The public field also contains personal names. Only link clear businesses.
  if (
    contractor &&
    /\b(?:INC|CORP|LLC|LTD|CO|COMPANY|ELECTRIC|ELECTRICAL|ROOFING|PLUMBING|CONSTRUCTION|POOL|HEATING|BUILDERS|SOLAR|MECHANICAL|HVAC|CONTRACTORS)\b/i.test(
      contractor,
    ) &&
    !/\b(?:OWNER|UNKNOWN|TBD)\b/i.test(contractor)
  ) {
    await entity('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    const phone = a.contractorsphone?.replace(/[-() .]/g, '')
    if (/^[2-9]\d{2}[2-9]\d{6}$/.test(phone)) {
      await entity('communication', { phone_number: '+1' + phone, email_address: null })
      await link('company_has_communication', 'company', 'communication')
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
