// Adelanto Permitted Units. BP_ISSUE_DT1 is a calendar date, not a timestamp.
// A multi-permit project has no breakdown of its individual permits.
const url = 'https://services.arcgis.com/OfAHRiWmqictxCRg/arcgis/rest/services/Permitted_Units_2021_2025/FeatureServer/0/query'
const fields = 'FID,JURIS_NAME,CNTY_NAME,APN,STREET_ADDRESS,JURS_TRACKING_ID,UNIT_CAT,BP_ISSUE_DT1,NO_BUILDING_PERMITS,STD_ADDRESS'
const scope = "CNTY_NAME = 'San Bernardino' AND JURIS_NAME = 'ADELANTO' AND NO_BUILDING_PERMITS = 1"

function date(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

// Compare both street fields. Subdivision lots are not unit identifiers.
function street(value) {
  if (typeof value !== 'string') return null
  const line = value.toUpperCase().trim().replace(/\s*,\s*LOT:\s*\d+$/, '').replace(/\s+/g, ' ')
  const match = /^([1-9]\d*) ([A-Z0-9][A-Z0-9 .'-]*) ([A-Z]+)$/.exec(line)
  const types = {
    AVENUE: 'Ave', BOULEVARD: 'Blvd', CIRCLE: 'Cir', COURT: 'Ct', DRIVE: 'Dr',
    LANE: 'Ln', PARKWAY: 'Pkwy', PLACE: 'Pl', ROAD: 'Rd', STREET: 'St',
    TERRACE: 'Ter', TRAIL: 'Trl', WAY: 'Way', LOOP: 'Loop', HIGHWAY: 'Hwy',
  }
  if (!match) return null
  const suffix = types[match[3]] ?? Object.values(types).find(v => v.toUpperCase() === match[3])
  const name = match[2].replace(/^ST\. /, 'SAINT ')
  if (!suffix || !/[A-Z]/.test(name) ||
      /\b(?:N|S|E|W|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST|UNKNOWN|UNASSIGNED|UNIT|APT|STE|SUITE|LOT|TBD|REDACTED|NONE|VACANT)\b/.test(name)) return null
  return { street_number: match[1], street_name: name, street_suffix_type: suffix }
}

function address(a) {
  const site = typeof a.STD_ADDRESS === 'string' &&
    /^([^,]+), (Adelanto), California, (9\d{4})(?:-(\d{4}))?$/i.exec(a.STD_ADDRESS.trim())
  const parsed = site && street(site[1])
  if (!parsed || JSON.stringify(parsed) !== JSON.stringify(street(a.STREET_ADDRESS))) return null
  return {
    ...parsed, street_pre_directional_text: null, street_post_directional_text: null,
    unit_identifier: null, route_number: null, county_name: a.CNTY_NAME,
    city_name: site[2].toUpperCase(), state_code: 'CA', country_code: 'US',
    postal_code: site[3], plus_four_postal_code: site[4] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures?.captures
  const request = captures?.[0]?.request
  const id = input.captures?.request_identifier
  const args = request?.multiValueQueryString
  if (captures?.length !== 1 || captures[0]?.name !== 'permit' || request?.method !== 'GET' ||
      request.url !== url || typeof id !== 'string' || !/^[1-9]\d*$/.test(id))
    return reject('INVALID_PERMIT_REQUEST')
  const raw = await readCapture('permit')
  let data
  try {
    data = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_PERMIT_JSON')
    throw error
  }
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) || data.features.length !== 1)
    return reject('INVALID_PERMIT_RESULT')
  const a = data.features[0]?.attributes
  if (!Number.isSafeInteger(a?.FID) || String(a.FID) !== id || a.NO_BUILDING_PERMITS !== 1 ||
      a.CNTY_NAME !== 'San Bernardino' || a.JURIS_NAME !== 'ADELANTO' || !date(a.BP_ISSUE_DT1) ||
      typeof a.JURS_TRACKING_ID !== 'string' || !/^[A-Za-z0-9-]+$/.test(a.JURS_TRACKING_ID) ||
      Object.keys(a).some(key => !fields.split(',').includes(key)))
    return reject('INVALID_PERMIT_RECORD')
  const where = scope + ' AND FID = ' + id +
    " AND BP_ISSUE_DT1 = DATE '" + a.BP_ISSUE_DT1 + "' AND JURS_TRACKING_ID = '" + a.JURS_TRACKING_ID + "'"
  if (Object.keys(args ?? {}).sort().join() !== 'f,outFields,returnGeometry,where' ||
      !Object.entries({ f: 'json', where, outFields: fields, returnGeometry: 'false' })
        .every(([key, value]) => Array.isArray(args[key]) && args[key].length === 1 && args[key][0] === value))
    return reject('PERMIT_REQUEST_MISMATCH')
  const site = address(a)
  if (!site) return reject('AMBIGUOUS_PERMIT_ADDRESS')
  if (!['SFA', 'SFD', 'ADU', '5+'].includes(a.UNIT_CAT)) return reject('UNKNOWN_UNIT_CATEGORY')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('address', site)
  await writeJson('property_improvement', {
    permit_number: a.JURS_TRACKING_ID, permit_issue_date: a.BP_ISSUE_DT1,
    improvement_status: 'Permitted', improvement_type: 'ResidentialConstruction',
    completion_date: null, contractor_type: null,
  })
  await writeJson('source_http_request', request)
  if (typeof a.APN === 'string' && /^\d{9}$/.test(a.APN) && a.APN !== '000000000') {
    await writeJson('parcel', { parcel_identifier: a.APN })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('normalized_address_has_source_http_request', 'address', 'source_http_request')
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
}
