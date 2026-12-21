const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

// Delaware County, Ohio. This rolling service publishes issue dates as text.
const layer = 'https://services2.arcgis.com/ziXVKVy3BiopMCCU/arcgis/rest/services/Building_Permits_from_August_2025_to_July_2026/FeatureServer/0/query'
const calendar = d => typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d
function printed(day) {
  const [y,m,d] = day.split('-')
  return Number(m) + '/' + Number(d) + '/' + y + ' 12:00:00 AM'
}
function validKey(key) {
  return key && Object.keys(key).sort().join() === 'issued,permit_number,request_identifier' &&
    typeof key.request_identifier === 'string' && /^[1-9]\d{0,9}$/.test(key.request_identifier) &&
    typeof key.permit_number === 'string' && /^[A-Z]+20\d\d-\d+$/.test(key.permit_number) &&
    calendar(key.issued)
}
function identify(a) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d) 12:00:00 AM$/.exec(a.ISSUED)
  if (!m || !Number.isSafeInteger(a.OBJECTID)) throw Error('Missing permit identity')
  const issued = [m[3],m[1].padStart(2,'0'),m[2].padStart(2,'0')].join('-')
  const key = {request_identifier:String(a.OBJECTID), permit_number:a.PERMIT_NO, issued}
  if (!validKey(key) || printed(issued) !== a.ISSUED) throw Error('Invalid permit identity')
  return key
}
function query(key) {
  const where = 'OBJECTID=' + key.request_identifier + " AND PERMIT_NO='" + key.permit_number +
    "' AND ISSUED='" + printed(key.issued) + "'"
  return {where:[where], outFields:['*'], returnGeometry:['false'], f:['json']}
}
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const key = identify(a)
  const id = a.SITE_APN
  const address = site(clean(a.SITE_ADDR))
  // Unit is a count of dwellings. Require one single-family permit and
  // independently verify the house number. Township is not a postal city.
  if (!valid(id) || clean(a.Num) !== address.street_number ||
      clean(a.TYPE) !== 'SINGLE FAMILY' || a.Unit !== 1 ||
      clean(a.PERMIT_TYP) !== 'RES BUILDING' || clean(a.PERMIT_SUB) !== 'NEW 1 2 3 FAMILY' ||
      !/^RESB/.test(key.permit_number)) throw invalidSourceRecord;
  return {a, id, key, address}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const {id, address, a, key} = parse(JSON.parse(await readCapture('source')))
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(key)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => q[k]?.length !== 1 || q[k][0] !== expected[k][0]) ||
      (key && key.request_identifier !== input.captures.request_identifier))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document','source_http_request',input.capture_documents.source)
  await emit('normalized_address', address)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')

  await emit('parcel', {parcel_identifier:id})
  await emit('property', {parcel_identifier:id, property_type:'LandParcel',
    property_usage_type:'Residential', property_legal_description_text:null,
    subdivision:a.SITE_SUBDI?.trim() || undefined})
  const contractor = clean(a.CONTRACTOR)
  const business = !bad.test(contractor) && /\b(?:BLDRS|BUILDERS|LLC|INC|CORP|LTD)\.?$/.test(contractor)
  await emit('property_improvement', {permit_number:key.permit_number, permit_issue_date:key.issued,
    improvement_type:'ResidentialConstruction', improvement_action:'New', improvement_status:'Permitted',
    contractor_type:/\b(?:BLDRS|BUILDERS)$/.test(contractor) ? 'Builder' : null, completion_date:null})
  await link('parcel_has_property_improvement','parcel','property_improvement')
  await link('property_has_property_improvement','property','property_improvement')
  await link('property_improvement_has_address','property_improvement','normalized_address')
  await emit('file',{name:'Delaware building permit ' + key.permit_number, document_type:'BuildingPermit', original_url})
  await link('property_improvement_has_file','property_improvement','file')
  if (business) {
    await emit('company',{name:a.CONTRACTOR.trim(),sunbiz_document_number:null})
    await link('property_improvement_has_contractor','property_improvement','company')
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
