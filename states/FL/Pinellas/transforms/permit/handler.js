// Florida Department of Environmental Protection, Bureau of Beaches and Coastal Systems.
// The CCCL layer stores calendar dates as UTC midnight. OBJECTID changes on reload.
const url = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const fields = 'PERM_TYPE_ID,PERMIT_NUM,STATUS,ISSUE_DATE,EXPIRE_DATE,DESCRIPTION_1,FIRST_LOCATION'
const scope = "PERM_TYPE_ID = 'CCCL' AND STATUS IN ('Issued','Closed')"
const number = /^PI\d{6}(?: [A-Z0-9]+)*$/
const dateOnly = ms => Number.isSafeInteger(ms) && ms >= Date.UTC(1970, 0) && ms < Date.UTC(2100, 0) && ms % 86400000 === 0
const lookup = id => scope + " AND PERMIT_NUM = '" + id + "'"

// Exclude events, beach cleaning, ambiguous/truncated descriptions and non-structural activities.
function category(text) {
  switch (text?.trim()) {
    case 'Bulkhead or Seawall': case 'Sandbag Structure': case 'Pier':
    case 'Walls - Sand Retaining': case 'Revetment or Toe Scour Protect':
    case 'Breakwater or Jetty': case 'Groin': case 'Return Wall':
    case 'Dune Construction or Reconstru': return 'DockAndShore'
    case 'Single Family Dwelling': case 'Multi-Family Dwelling': return 'ResidentialConstruction'
    case 'Garage': case 'Bathhouse or Cabana': case 'Storage Facilities':
    case 'Decks not attached, Gazebos, P': case 'Decks, Porches, and Balconies':
    case 'Elevator Shaft': return 'GeneralBuilding'
    case 'Swimming Pool': case 'Spas, Hot Tubs and other small': return 'PoolSpaInstallation'
    case 'Fences and Railings - Privacy,': case 'Fences - Sand Collecting': return 'Fencing'
    case 'Demolition': return 'Demolition'
    case 'Paved Area more than 144 Squar': case 'Paved Area 144 Sq Ft Or Less':
    case 'Walkways, Boardwalks And/Or St': case 'Ramps': case 'Grading':
    case 'Excavation': case 'Parking Area - Unpaved': return 'SiteDevelopment'
    default: return null
  }
}

function address(raw) {
  if (typeof raw !== 'string') return null
  const line = raw.toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+), *([A-Z ]+?)(?:,? FL)?(?:,? (33\d{3}))?$/.exec(line)
  if (!match) return null
  const city = match[3].replace(/ BCH$/, ' BEACH').replace(/^ST\.?P/, 'ST P').replace(/^N REDINGTON /, 'NORTH REDINGTON ')
  if (!/^(?:INDIAN ROCKS BEACH|INDIAN SHORES|BELLEAIR BEACH|BELLEAIR SHORES?|CLEARWATER(?: BEACH)?|DUNEDIN|MADEIRA BEACH|(?:NORTH )?REDINGTON BEACH|REDINGTON SHORES?|ST PETE BEACH|ST PETERSBURG(?: BEACH)?|TARPON SPRINGS|TREASURE ISLAND)$/.test(city)) return null
  const parts = match[2].trim().split(' ')
  const dir = { NORTH:'N', SOUTH:'S', EAST:'E', WEST:'W', N:'N', S:'S', E:'E', W:'W', NE:'NE', NW:'NW', SE:'SE', SW:'SW' }
  const suffixes = { AVENUE:'Ave', AVE:'Ave', BOULEVARD:'Blvd', BLVD:'Blvd', DRIVE:'Dr', DR:'Dr',
    LANE:'Ln', LN:'Ln', PLAZA:'Plz', POINT:'Pt', PT:'Pt', ROAD:'Rd', RD:'Rd', STREET:'St', ST:'St',
    TRAIL:'Trl', TRL:'Trl', WAY:'Way' }
  const post = dir[parts.at(-1)] ? dir[parts.pop()] : null
  const suffix = suffixes[parts.pop()]
  const pre = parts.length > 1 && dir[parts[0]] ? dir[parts.shift()] : null
  const street = parts.join(' ')
  if (!suffix || !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
      /\b(?:AND|OR|UNKNOWN|UNASSIGNED|VACANT|NONE|TEST|EXEMPT|REDACTED|UNIT|APT)\b/.test(street)) return null
  return {
    country_code: 'US', state_code: 'FL', county_name: 'Pinellas', city_name: city,
    postal_code: match[4] || null, plus_four_postal_code: null, street_number: match[1],
    street_pre_directional_text: pre, street_name: street, street_suffix_type: suffix,
    street_post_directional_text: post, unit_identifier: null, route_number: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const id = input.captures.request_identifier
  const args = request?.multiValueQueryString
  if (captures.length !== 1 || captures[0].name !== 'permit' || request?.method !== 'GET' ||
      request.url !== url || typeof id !== 'string' || !number.test(id) ||
      Object.keys(args ?? {}).sort().join() !== 'f,outFields,returnGeometry,where' ||
      !Object.entries({ f: 'json', where: lookup(id), outFields: fields, returnGeometry: 'false' })
        .every(([key, value]) => Array.isArray(args[key]) && args[key].length === 1 && args[key][0] === value))
    return reject('INVALID_PERMIT_REQUEST')
  const data = JSON.parse(await readCapture('permit'))
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) || !data.features.length)
    return reject('INVALID_PERMIT_RESULT')
  const row = data.features[0]?.attributes
  if (row?.PERM_TYPE_ID !== 'CCCL' || row.PERMIT_NUM !== id || !['Closed','Issued'].includes(row.STATUS) ||
      Object.keys(row).sort().join() !== fields.split(',').sort().join() ||
      data.features.some(item => JSON.stringify(item.attributes) !== JSON.stringify(row)))
    return reject('INVALID_PERMIT_RECORD')
  if (!dateOnly(row.ISSUE_DATE)) return reject('INVALID_PERMIT_DATES')
  const site = address(row.FIRST_LOCATION)
  if (!site) return reject('AMBIGUOUS_PERMIT_ADDRESS')
  const type = category(row.DESCRIPTION_1)
  if (!type) return reject('UNSUPPORTED_PERMIT_TYPE')

  // A closed record establishes historical issuance. Expiry does not establish closure or completion.
  const permit = {
    permit_number: id,
    permit_issue_date: new Date(row.ISSUE_DATE).toISOString().slice(0, 10),
    improvement_type: type, improvement_status: 'Permitted',
    improvement_action: type === 'Demolition' ? 'Remove' : null,
    completion_date: null, contractor_type: null,
  }
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('address', site)
  await writeJson('property_improvement', permit)
  await writeJson('source_http_request', request)
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
}
