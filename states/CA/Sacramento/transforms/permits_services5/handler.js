function clean(value) {
  return String(value ?? '').trim() || null
}

function parseAddress(line, city, postal, unit) {
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) throw Error('Conflicting unit identifiers')
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if ((town && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))) || (clean(postal) && !zip) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    throw Error('Invalid or incomplete Sacramento situs')
  const tokens = street.split(' ')
  const number = tokens.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const expanded = { STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', BOULEVARD: 'Blvd', DRIVE: 'Dr', PLACE: 'Pl',
    COURT: 'Ct', LANE: 'Ln', CIRCLE: 'Cir', HIGHWAY: 'Hwy', PARKWAY: 'Pkwy', TERRACE: 'Ter', TRAIL: 'Trl' }
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = expanded[tokens.at(-1)] ?? suffixes.find(s => s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || /\b(?:ST|AVE|RD|BLVD|WAY|DR|CT|LN) \d/.test(name))
    throw Error('Missing or ambiguous street name')
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town ?? null, county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
  }
}

const endpoint = 'https://services5.arcgis.com/54falWtcpty3V47Z/ArcGIS/rest/services/BldgPermitIssued_Archive/FeatureServer/0/query'

function issueDate(value) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  if (!m) return null
  const date = [m[3], m[1], m[2]].join('-')
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : null
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const requestFor = name => input.captures.captures.find(c => c.name === name)?.request
  async function source(name, entities) {
    const key = 'source_http_request_' + name
    await writeJson(key, requestFor(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
  const data = JSON.parse(await readCapture('permit'))
  const record = data.features?.[0]?.attributes
  const request = requestFor('permit')
  const where = request?.multiValueQueryString?.where
  if (request?.url !== endpoint || request.method !== 'GET' || where?.length !== 1 ||
      data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      !Number.isSafeInteger(record.OBJECTID) || where[0] !== 'OBJECTID=' + record.OBJECTID ||
      !record.Application?.trim() || record.Rpt_Status !== 'Issued' || !issueDate(record.Status_Date))
    throw Error('Issued permit mismatch')
  if (!/^\d{14}$/.test(record.Parcel_No)) throw Error('Invalid permit parcel')
  const site = parseAddress(record.Address, null, record.ZIP)
  const issued = issueDate(record.Status_Date)
  const statuses = {
    Finaled: 'Completed', Issued: 'Permitted', Cancelled: 'Cancelled', 'On Hold': 'OnHold',
  }
  const construction = { Residential: 'ResidentialConstruction', Commercial: 'CommercialConstruction' }
  const activity = clean(record.Activity_Code)?.toUpperCase()
  const action = record.Sub_Type === 'New Building' || /\bNEW CONSTRUCTION\b/.test(activity) ? 'New'
    : /\bGENERAL REPAIR\b/.test(activity) ? 'Repair'
    : /\bINTERIOR REM(?:ODEL)?-RES\b/.test(activity) ? 'Alteration' : null
  const type = record.Sub_Type === 'New Building' ? construction[record.Type] : /\b(?:WRECK|DEMOLITION)\b/.test(activity) ? 'Demolition' : null
  await writeJson('property_improvement', {
    permit_number: record.Application,
    application_received_date: null,
    permit_issue_date: issued,
    permit_close_date: null,
    improvement_type: type ?? null,
    improvement_action: action,
    improvement_status: statuses[record.Current_Status] ?? null,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('normalized_address', site)
  await writeJson('parcel', { parcel_identifier: record.Parcel_No })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await source('permit', ['property_improvement', 'parcel', 'normalized_address'])
}
