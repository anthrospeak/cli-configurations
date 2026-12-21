// City of San Marcos, Texas, Permit layer 2. The city spans county lines.
// Limit coverage to interior Hays areas using the permit's own verified point.
// No point, outlying sites and points near county boundaries are out of scope.
const endpoint = 'https://services1.arcgis.com/Hug9pbs2TYetbCha/arcgis/rest/services/Permit/FeatureServer/2/query'
function inScope(point) {
  const { x, y } = point || {}
  return Number.isFinite(x) && Number.isFinite(y) && x > -98.01 && y < 29.99 &&
    ((x < -97.91 && y > 29.85) || (x < -97.865 && y > 29.92) || (x < -97.95 && y > 29.823))
}
const types = {
  Mechanical: 'MechanicalHVAC', Electrical: 'Electrical', Plumbing: 'Plumbing',
  Irrigation: 'LandscapeIrrigation', Landscaping: 'LandscapeIrrigation', Solar: 'Solar',
  Addition: 'BuildingAddition', Foundation: 'GeneralBuilding', Fence: 'Fencing',
  'Tenant Finish Out': 'GeneralBuilding', 'Interior Demo': 'Demolition', Remodel: 'GeneralBuilding',
  'New Commercial': 'CommercialConstruction', 'Moving Permit': 'StructureMove',
  Roofing: 'Roofing', Shell: 'GeneralBuilding', 'Deck/Patio': 'GeneralBuilding',
  'New Residential': 'ResidentialConstruction', Driveway: 'DrivewayPermit',
  Demolition: 'Demolition', Pool: 'PoolSpaInstallation', 'Residential Remodel': 'ResidentialConstruction',
  'Commercial Remodel': 'CommercialConstruction', 'Accessory Dwelling': 'ResidentialConstruction',
  'Fire Alarm': 'FireProtectionSystem', 'Fire System': 'FireProtectionSystem',
  'Fire Sprinkler': 'FireProtectionSystem', 'Fire Hood': 'FireProtectionSystem',
  'Underground (Fire)': 'FireProtectionSystem', 'ROW Permit': 'RightOfWayPermit',
  Shed: 'GeneralBuilding', 'Site Prep.': 'SiteDevelopment', New: 'GeneralBuilding',
  Replacement: 'GeneralBuilding',
}
const statuses = { Issued: 'Permitted', Completed: 'Completed', 'Inspection Hold': 'OnHold' }
const clean = v => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing = /\b(?:NA|N A|UNKNOWN|UNK|TBD|VACANT|NOT ASSIGNED|NOT AVAILABLE|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|PENDING|INVALID|CONFIDENTIAL|UNDISCLOSED|REDACTED|NO (?:NAME|SITUS|ADDRESS|STREET))\b|^X+$/
function site(row) {
  const line = clean(row.ADDRESS)
  const match = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('No single numbered permit address')
  const [, number, pre, raw, unit] = match
  const parts = raw.split(' ')
  const post = parts.length > 1 && /^(?:[NS][EW]?|[EW])$/.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && /^(ST|RD|LN|BLVD|PKWY|HWY|DR|AVE|TRL|WAY|PL|PASS|TRCE|CT|CIR|CV|TER|LOOP|BND|VW|RUN|VLY|XING|PATH|WALK|SQ|PT|CRK)$/.test(parts.at(-1)) ? parts.pop() : null
  const street = parts.join(' ')
  const route = /^(?:IH|FM|RR|RM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|APT|APARTMENT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|TRLR|BOX|AND|AT|TX)\b/.test(street) ||
      (!route && / \d/.test(street)) || missing.test(street) || missing.test(unit || '') || /^0+$/.test(unit))
    throw invalidSourceRecord;
  for (const field of [row.DESCRIPTION, row.ProjectName]) {
    const label = clean(field)
    for (const m of label.matchAll(/\b(?:APT|STE|UNIT|SUITE) #?([A-Z0-9-]+)\b/g)) {
      if ((unit || /\d/.test(m[1])) && m[1] !== unit) throw invalidSourceRecord;
    }
    for (const m of label.matchAll(/\b(?:ST|LN|DR|RD|AVE|CT|BLVD|TRL|LOOP|CV|PKWY) #\s*([A-Z0-9-]+)\b/g)) {
      if (m[1] !== unit) throw invalidSourceRecord;
    }
    const repeated = /\b([1-9]\d*[A-Z]? [A-Z][A-Z .'-]*? (?:ST|LN|DR|RD|AVE|CT|BLVD|TRL|LOOP|CV|PKWY))\b/.exec(label)
    if (repeated && !(line + ' ').startsWith(repeated[1] + ' ')) throw Error('Conflicting permit street')
  }
  return { country_code: 'US', county_name: 'Hays', state_code: 'TX', city_name: null,
    postal_code: null, plus_four_postal_code: null, street_number: number, street_name: street,
    street_pre_directional_text: pre || null, street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}
function calendar(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > Date.now()) throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function selector(row) {
  const { GlobalID, PERMITID, PROJECTNUMBER, ISSUED } = row
  if (typeof GlobalID !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(GlobalID) ||
      typeof PERMITID !== 'string' || !/^[1-9]\d*$/.test(PERMITID) ||
      typeof PROJECTNUMBER !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/i.test(PROJECTNUMBER) || !/[1-9]/.test(PROJECTNUMBER))
    throw Error('Invalid permit identity')
  calendar(ISSUED)
  return { GlobalID, PERMITID, PROJECTNUMBER, ISSUED }
}
function query(key) {
  const { GlobalID, PERMITID, PROJECTNUMBER, ISSUED } = selector(key)
  const stamp = new Date(ISSUED).toISOString().slice(0, 19).replace('T', ' ')
  if (ISSUED % 1000) throw Error('Expected whole-second permit timestamp')
  return { where: ["GlobalID='" + GlobalID + "' AND PERMITID='" + PERMITID +
    "' AND PROJECTNUMBER='" + PROJECTNUMBER + "' AND ISSUED=TIMESTAMP '" + stamp + "'"],
    outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}
function features(data) {
  // Empty results omit spatial metadata on this service.
  if (!data.error && data.objectIdFieldName === 'OBJECTID' && data.globalIdFieldName === 'GlobalID' &&
      Array.isArray(data.features) && !data.features.length) return []
  if (data.error || !Array.isArray(data.features) || data.geometryType !== 'esriGeometryPoint' ||
      data.spatialReference?.wkid !== 4326) throw invalidSourceRecord;
  return data.features
}
function eligible(feature) {
  return inScope(feature.geometry) && Object.hasOwn(types, feature.attributes.TYPE) &&
    Object.hasOwn(statuses, feature.attributes.STATUS)
}
function permit(data) {
  const rows = features(data)
  if (data.exceededTransferLimit || rows.length !== 1 || !eligible(rows[0])) throw invalidSourceRecord;
  const row = rows[0].attributes
  const key = selector(row)
  const applied = row.APPLIED == null ? undefined : calendar(row.APPLIED)
  if (applied && applied > calendar(row.ISSUED)) throw invalidSourceRecord;
  return { key, row, applied, address: site(row) }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const entries = input.captures.captures
  if (entries.length !== 1 || entries[0].name !== 'permit') throw invalidSourceRecord;
  const request = entries[0].request
  const { row, key, applied, address } = permit(JSON.parse(await readCapture('permit')))
  const expected = query(key)
  const q = request.multiValueQueryString
  if (request.url !== endpoint || request.method !== 'GET' || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw Error('Captured permit disagrees with request')
  const action = { New: 'New', 'New Residential': 'New', 'New Commercial': 'New',
    Replacement: 'Replacement', Addition: 'Addition', Demolition: 'Remove', 'Interior Demo': 'Remove',
    Remodel: 'Alteration', 'Commercial Remodel': 'Alteration', 'Residential Remodel': 'Alteration',
    'Tenant Finish Out': 'Alteration' }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', {
    permit_number: key.PROJECTNUMBER, permit_issue_date: calendar(key.ISSUED), application_received_date: applied,
    improvement_status: statuses[row.STATUS], improvement_type: types[row.TYPE],
    improvement_action: action[row.TYPE] || null, completion_date: null, contractor_type: null,
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', { name: 'San Marcos ' + row.TYPE + ' permit ' + key.PROJECTNUMBER + ' (ID ' + key.PERMITID + ')',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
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
