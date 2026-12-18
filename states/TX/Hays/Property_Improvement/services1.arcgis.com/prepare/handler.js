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
    throw Error('Ambiguous street, placeholder or multiple units')
  for (const field of [row.DESCRIPTION, row.ProjectName]) {
    const label = clean(field)
    for (const m of label.matchAll(/\b(?:APT|STE|UNIT|SUITE) #?([A-Z0-9-]+)\b/g)) {
      if ((unit || /\d/.test(m[1])) && m[1] !== unit) throw Error('Conflicting permit unit')
    }
    for (const m of label.matchAll(/\b(?:ST|LN|DR|RD|AVE|CT|BLVD|TRL|LOOP|CV|PKWY) #\s*([A-Z0-9-]+)\b/g)) {
      if (m[1] !== unit) throw Error('Conflicting permit unit')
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
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > Date.now()) throw Error('Invalid permit timestamp')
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
      data.spatialReference?.wkid !== 4326) throw Error('Unexpected city permit response')
  return data.features
}
function eligible(feature) {
  return inScope(feature.geometry) && Object.hasOwn(types, feature.attributes.TYPE) &&
    Object.hasOwn(statuses, feature.attributes.STATUS)
}
function permit(data) {
  const rows = features(data)
  if (data.exceededTransferLimit || rows.length !== 1 || !eligible(rows[0])) throw Error('Expected one in-scope issued permit')
  const row = rows[0].attributes
  const key = selector(row)
  const applied = row.APPLIED == null ? undefined : calendar(row.APPLIED)
  if (applied && applied > calendar(row.ISSUED)) throw Error('Application dated after issue')
  return { key, row, applied, address: site(row) }
}

export async function list({ from, to, params, tools }) {
  const valid = day => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
  if (!valid(from) || !valid(to) || from > to || Object.keys(params || {}).length)
    throw Error('Specify only inclusive issue dates')
  const until = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const where = "ISSUED >= DATE '" + from + "' AND ISSUED < DATE '" + until + "'"
  const keys = []
  const seen = new Set()
  let last = 0
  for (;;) {
    const response = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: {
      where: [where + ' AND OBJECTID>' + last], outFields: ['OBJECTID,GlobalID,PERMITID,PROJECTNUMBER,ISSUED,STATUS,TYPE'],
      orderByFields: ['OBJECTID ASC'], returnGeometry: ['true'], outSR: ['4326'], resultRecordCount: ['1000'], f: ['json'],
    } })
    if (response.status !== 200) throw Error('Permit list HTTP ' + response.status)
    const data = response.json()
    const page = features(data)
    if (!page.length && data.exceededTransferLimit) throw Error('Truncated permit list')
    for (const feature of page) {
      const row = feature.attributes
      const date = calendar(row.ISSUED)
      if (!Number.isSafeInteger(row.OBJECTID) || row.OBJECTID <= last || date < from || date > to)
        throw Error('Unordered or out-of-range permit results')
      last = row.OBJECTID
      if (!eligible(feature)) continue
      const key = selector(row)
      if (seen.has(key.GlobalID)) throw Error('Duplicate permit feature')
      seen.add(key.GlobalID)
      keys.push(key)
    }
    if (!data.exceededTransferLimit) return keys
  }
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join() !== 'GlobalID,ISSUED,PERMITID,PROJECTNUMBER')
    throw Error('Use an unchanged San Marcos permit list row')
  const response = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input) })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  const { key } = permit(response.json())
  if (Object.keys(key).some(k => key[k] !== input[k])) throw Error('Permit differs from list')
  await tools.capture.save('permit', response)
}
