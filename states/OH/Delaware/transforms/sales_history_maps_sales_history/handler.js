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

// Delaware County, Ohio Auditor's GIS Office. Reference only. No redistribution.
const layer = 'https://maps.delco-gis.org/arcgiswebadaptor/rest/services/AuditorGISWebsite/AuditorQuery_SalesReport/MapServer/0/query'
const query = id => ({where:["PARCELID='" + id + "'"], outFields:['*'], returnGeometry:['false'], f:['json']})
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const id = a.PARCELID
  const line = clean(a.LSN), city = clean(a.CITY), zip = clean(a.ZIP)
  if (!valid(id) || a.STATE !== 'OH' || clean(a.SITEADDRESS) !== [line, city, 'OH', zip].join(' '))
    throw invalidSourceRecord;
  const address = site(line, city, zip)
  // This layer exposes one latest date per parcel, with no allocation or parcel count.
  const stamp = a.SaleDate
  if (!Number.isSafeInteger(stamp) || stamp % 86400000 !== 0 ||
      stamp < Date.UTC(1800,0,1) || stamp > Date.now())
    throw invalidSourceRecord;
  const day = new Date(stamp).toISOString().slice(0,10)
  if (['1899-12-30','1900-01-01','1970-01-01'].includes(day)) throw Error('Sentinel transfer date')
  return {a, address, id, day}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const {id, address, a, day} = parse(JSON.parse(await readCapture('source')))
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => q[k]?.length !== 1 || q[k][0] !== expected[k][0]))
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

  await emit('property', {property_type:'LandParcel', parcel_identifier:id,
    property_legal_description_text:null, subdivision:a.SUB_NAME?.trim() || undefined})
  await link('property_has_address','property','normalized_address')
  await emit('location', {township:null, range:null, section:null, block:null})
  await link('property_has_location','property','location')
  await emit('sales_history', {ownership_transfer_date:day})
  await link('property_has_sales_history','property','sales_history')
  await emit('file', {name:'Delaware Auditor sales report ' + id, original_url})
  await link('property_has_file','property','file')
  await link('sales_history_has_file','sales_history','file')
  if (a.PHOTO_URL && new RegExp('^https://files[.]delco-gis[.]org/photos/' + id + '(?:_[A-Za-z0-9_]+)?[.]jpg$').test(a.PHOTO_URL)) {
    await emit('file', {name:'Delaware parcel photograph ' + id, original_url:a.PHOTO_URL}, 'file_photo')
    await link('property_has_file','property','file_photo')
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
