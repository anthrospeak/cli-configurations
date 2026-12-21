const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const pinPattern = /^[A-Z]\d{13}$/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function address(line, unit = '') {
  const street = clean(line).toUpperCase()
  const invalid = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(street)
  const extra = clean(unit).toUpperCase().replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '')
  if (!m || invalid.test(street) || invalid.test(extra) ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(extra)) ||
      (extra && m[3] && m[3] !== extra) || /^0+$/.test(extra || m[3] || ''))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: extra || m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Butler', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://gismaps.bceo.org/server/rest/services/Public/ParcelQuery/FeatureServer/0/query'
const where = pin => "PIN='" + pin + "'"

function parcel(data, pin) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  if (!pinPattern.test(pin) || data.error || data.exceededTransferLimit ||
      data.features?.length !== 1 || a?.PIN !== pin)
    throw invalidSourceRecord;
  const c = feature.centroid
  if (data.spatialReference?.wkid !== 4326 || !Number.isFinite(c?.x) || !Number.isFinite(c?.y) ||
      c.x < -85 || c.x > -84 || c.y < 39 || c.y > 40)
    throw Error('Invalid parcel centroid')
  if (a.ACRES != null && (!Number.isFinite(a.ACRES) || a.ACRES < 0))
    throw Error('Invalid acreage')
  return { a, site: address(a.LOCATION), c }
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const [capture] = input.captures.captures
  const request = capture?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PIN
  const {a, site, c} = parcel(data, id)
  const query = request?.multiValueQueryString
  if (input.captures.captures.length !== 1 || capture.name !== 'source' ||
      request?.url !== url || request.method !== 'GET' || query?.where?.length !== 1 ||
      query.where[0] !== where(id) || query.outFields?.join() !== '*')
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, name, value) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const facts = {
    parcel: {parcel_identifier: id},
    normalized_address: site,
    location: {longitude: c.x, latitude: c.y, township: null, range: null, section: null, block: null},
    file: {name: 'Butler County Engineer ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A')}
  }
  await emit('property', 'property', {parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null})
  if (a.ACRES) {
    facts.lot = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null
  }
    facts.lot.lot_size_acre = a.ACRES
    facts.lot.lot_type = a.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  }
  for (const [key, value] of Object.entries(facts)) {
    await emit(key, key, value)
    await link('property_has_' + (key === 'normalized_address' ? 'address' : key), 'property', key)
  }
  const owner = clean(a.OWNER)
  if (owner) await party(owner, 'owner', 'property')
  async function party(text, label, target, source = 'profileall') {
    const business = /\b(?:LLC|LTD|INC|CORP|COMPANY|ASSOCIATION)\.?$/.test(text) && !/[&@]/.test(text)
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/.exec(text)
    if (!business && (!person || /\b(?:TR|TRUST|TRUSTEE|LLC|LTD|BANK|INC|CO|ASSOCIATION|CORP|COMPANY|ESTATE|HEIRS|AND|OR|ET AL|CITY|STATE|DEPARTMENT|UNITED STATES|SECRETARY|SURV)\b/.test(text))) return
    const type = business ? 'company' : 'person'
    const key = type + '_' + label
    const title = s => s[0] + s.slice(1).toLowerCase()
    await emit(type, key, business ? {name: text, sunbiz_document_number: null} : {
      last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] || null,
      prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null
    }, source)
    if (target === 'property') await link(type + '_has_property', key, target)
    else await link('sales_history_has_' + type, target, key)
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
