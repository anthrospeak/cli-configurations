const endpoint = 'https://interactivemaps.sugarlandtx.gov/512/rest/services/Planning/Permits/MapServer/0/query'
const text = value => (value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
function date(ms) {
  if (ms == null) return null
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}

function address(row) {
  const number = text(row.ADDRESSLINE1)
  const street = text(row.ADDRESSLINE2)
  const city = text(row.CITY)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(text(row.POSTALCODE))
  const unit = text(row.UNITORSUITE)
  const pre = text(row.PREDIRECTION)
  const post = text(row.POSTDIRECTION)
  const placeholder = /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|INVALID|NONE|NULL|TBD|VACANT|PENDING|REDACTED|NO (?:SITUS|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:UNIT|APT|SUITE|STE|[NS][EW]?|[EW])\b/.test(street) || text(row.ADDRESSLINE3) ||
      placeholder.test(street) || placeholder.test(unit) || (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
      [pre, post].some(d => d && !/^(?:[NS][EW]?|[EW])$/.test(d)) ||
      city !== 'SUGAR LAND' || text(row.STATE) !== 'TX' || !zip || /^(00000|99999)$/.test(zip[1]))
    throw invalidSourceRecord;
  // The map gives the base street name, directions and suite separately.
  // It does not publish a street suffix. Preserve the city and ZIP as given.
  return {
    country_code: 'US', county_name: 'Fort Bend', state_code: text(row.STATE), city_name: city,
    street_number: number, street_name: street, street_suffix_type: null,
    street_pre_directional_text: pre || null, street_post_directional_text: post || null,
    postal_code: zip[1], plus_four_postal_code: zip[2] || null, unit_identifier: unit || null, route_number: null,
  }
}

function improvement(row) {
  const kind = text(row.PERMITTYPE)
  const work = text(row.PERMITWORKCLASS)
  const status = text(row.PERMITSTATUS)
  const types = {
    'BUILDING - BUILDING RESIDENTIAL': 'ResidentialConstruction',
    'BUILDING - BUILDING COMMERCIAL': 'CommercialConstruction',
    'BUILDING - ELECTRICAL': 'Electrical', 'BUILDING - PLUMBING': 'Plumbing',
    'BUILDING - MECHANICAL': 'MechanicalHVAC', 'BUILDING - FENCE': 'Fencing',
  }
  const specific = { 'ADDITION': 'BuildingAddition', 'POOL': 'PoolSpaInstallation',
    'DEMOLITION': 'Demolition', 'ROOF': 'Roofing', 'SOLAR': 'Solar' }
  const action = { 'NEW CONSTRUCTION': 'New', 'ADDITION': 'Addition', 'REMODEL': 'Alteration',
    'BUILDOUT': 'Alteration', 'DEMOLITION': 'Remove', 'REPLACEMENT': 'Replacement', 'FOUNDATION REPAIR': 'Repair' }
  const states = { COMPLETE: 'Completed', ISSUED: 'Permitted', CANCELLED: 'Cancelled', 'ON HOLD': 'OnHold',
    'PERMIT ISSUED-READY TO SCHEDULE INSPECTION': 'Permitted' }
  const type = specific[work] || types[kind]
  if (!type) throw Error('Unrecognized Sugar Land permit type')
  const applied = date(row.APPLYDATE)
  const issued = date(row.ISSUEDATE)
  const closed = date(row.FINALIZEDATE)
  if (!issued || (applied && applied > issued) || (closed && closed < issued))
    throw Error('Missing or conflicting permit timeline')
  return {
    permit_number: row.PERMITNUMBER, improvement_type: type, improvement_action: action[work] || null,
    improvement_status: states[status] || null, application_received_date: applied, permit_issue_date: issued,
    // Finalization is the permit close date. No completion or inspection day is given.
    permit_close_date: closed, completion_date: null, contractor_type: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit') throw invalidSourceRecord;
  const request = captures[0].request
  const result = JSON.parse(await readCapture('permit'))
  if (result.error || result.exceededTransferLimit || result.features?.length !== 1)
    throw invalidSourceRecord;
  const row = result.features[0].attributes
  const id = row.PERMITNUMBER
  const query = request.multiValueQueryString
  const where = query?.where
  if (request.method !== 'GET' || request.url !== endpoint || typeof id !== 'string' ||
      !/^[A-Z0-9]+(?:[ -][A-Z0-9]+)+$/.test(id) || !/[1-9]/.test(id) ||
      query?.outFields?.length !== 1 || query.outFields[0] !== '*' ||
      where?.length !== 1 || where[0] !== "PERMITNUMBER = '" + id + "'")
    throw invalidSourceRecord;
  const situs = address(row)
  const permit = improvement(row)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function entity(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  const doc = input.capture_documents?.permit
  if (doc) await link('source_http_request_has_source_document', 'source_http_request', doc)
  await entity('property_improvement', permit)
  await entity('normalized_address', situs)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const parcel = text(row.PARCELNUMBER)
  if (parcel) {
    if (!/^\d{4}-\d{2}-\d{3}-\d{4}-\d{3}$/.test(parcel) || !/[1-9]/.test(parcel))
      throw invalidSourceRecord;
    await entity('parcel', { parcel_identifier: parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  // Percent-encode the query wildcard for the lexicon's URI format.
  const url = endpoint + '?where=' + encodeURIComponent(where[0]).replace(/'/g, '%27') +
    '&outFields=%2A&returnGeometry=false&f=json'
  await entity('file', { name: 'City of Sugar Land permit ' + id, original_url: url, document_type: 'BuildingPermit' })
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
