// Lake Property Appraiser working archive. Date-only fields are encoded at UTC midnight.
const url = 'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query'
const fields = 'OBJECTID,Bld_Permit_Type,BpmtNumber,BpmttIssDate,BpmtCmpDate,BpmtDescpt,BRDescription,ParcelNumber'

function calendar(ms) {
  return Number.isSafeInteger(ms) && ms % 86400000 === 0 && ms >= Date.UTC(1900, 0, 1) && ms < Date.UTC(2100, 0, 1)
}

function site(row) {
  const issued = row.BpmttIssDate
  // January 1 is a mass carryover with prior-year permit numbers.
  if (!calendar(issued) || issued === Date.UTC(2021, 0, 1) ||
      (row.BpmtCmpDate !== null && (!calendar(row.BpmtCmpDate) || row.BpmtCmpDate < issued)) ||
      row.Bld_Permit_Type !== '0001' || row.BRDescription !== 'RESIDENTIAL BLDG (SFR, MH, MODULAR, TOWNHOME)' ||
      typeof row.BpmtNumber !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.BpmtNumber) ||
      !/[1-9]/.test(row.BpmtNumber) || typeof row.ParcelNumber !== 'string' ||
      !/^\d{6}[A-Z0-9]{12}$/.test(row.ParcelNumber) || /^0+$/.test(row.ParcelNumber) ||
      typeof row.BpmtDescpt !== 'string') return null

  // Only an explicit single-family residence followed by a complete street is sufficient.
  const text = row.BpmtDescpt.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = /^SFR (?:\d+ ?SF )?(?:\d+BR\/\d+BA )?([1-9]\d{0,5}) ([A-Z][A-Z '-]*) ([A-Z]+)$/.exec(text)
  if (!match || /\b(?:UNKNOWN|UNASSIGNED|TBD|CANCELLED|REDACTED|NOTES|UNIT|APT|LOT|VACANT|NONE|ADDRESS|TEST)\b/.test(text))
    return null
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'
    .split(' ').find(s => s.toUpperCase() === match[3])
  if (!suffix) return null
  const tokens = match[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  if (tokens.some(t => dir.test(t))) return null
  return {
    street_number: match[1], street_name: tokens.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: null, unit_identifier: null, route_number: null,
    county_name: 'Lake', state_code: 'FL', country_code: 'US', city_name: null, postal_code: null, plus_four_postal_code: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures
  const id = input.captures.request_identifier
  const request = captures[0]?.request
  const args = request?.multiValueQueryString
  if (captures.length !== 1 || captures[0].name !== 'permit' || request?.method !== 'GET' ||
      request.url !== url || typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id) ||
      Object.keys(args ?? {}).sort().join() !== 'f,outFields,returnGeometry,where' ||
      !Object.entries({ f: 'json', where: 'OBJECTID = ' + id, outFields: fields, returnGeometry: 'false' })
        .every(([key, value]) => Array.isArray(args[key]) && args[key].length === 1 && args[key][0] === value))
    return reject('INVALID_PERMIT_REQUEST')
  const data = JSON.parse(await readCapture('permit'))
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) || data.features.length !== 1)
    return reject('INVALID_PERMIT_RESULT')
  const row = data.features[0]?.attributes
  if (row?.OBJECTID !== Number(id) || Object.keys(row).some(key => !fields.split(',').includes(key)))
    return reject('INVALID_PERMIT_RECORD')
  const address = site(row)
  if (!address) return reject('UNSUPPORTED_RESIDENTIAL_PERMIT')

  const date = ms => new Date(ms).toISOString().slice(0, 10)
  await writeJson('address', address)
  await writeJson('parcel', { parcel_identifier: row.ParcelNumber })
  await writeJson('property_improvement', {
    permit_number: row.BpmtNumber,
    permit_issue_date: date(row.BpmttIssDate),
    completion_date: row.BpmtCmpDate === null ? null : date(row.BpmtCmpDate),
    improvement_status: row.BpmtCmpDate === null ? 'Permitted' : 'Completed',
    improvement_type: 'ResidentialConstruction',
    improvement_action: null, contractor_type: null, application_received_date: null,
  })
  await writeJson('source_http_request', request)
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
}
