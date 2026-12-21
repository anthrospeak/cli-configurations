const url = 'https://scgisa.starkcountyohio.gov/arcgis/rest/services/Auditor/StarkCountySales/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^[0-9]{7,8}$/.test(id) && !/^0+$/.test(id)
const query = id => ({
  where: ["PARID='" + id + "'"], outFields: ['*'], returnGeometry: ['false'],
  returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const placeholder = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'.split(' ')
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/

function address(line, locality) {
  const street = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  const city = /^([A-Z][A-Z '-]+?),? OH (4\d{4})(?:[- ](\d{4}))?$/.exec(locality)
  if (!street || !city || placeholder.test(line + ' ' + locality) || /^0+[A-Z]?$/.test(street[3]))
    throw invalidSourceRecord;
  const words = street[2].split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => direction.test(w) || !/[A-Z1-9]/.test(w) ||
    /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(w))) throw invalidSourceRecord;
  return {
    street_number: street[1], street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: street[3] || null,
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    route_number: null, county_name: 'Stark', state_code: 'OH', country_code: 'US'
  }
}

function records(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || data.spatialReference?.wkid !== 4326) throw invalidSourceRecord;
  const seen = new Set()
  for (const {attributes: a, centroid} of data.features) {
    if (a?.PARID !== id || !Number.isSafeInteger(a.OBJECTID) || seen.has(a.OBJECTID))
      throw invalidSourceRecord;
    seen.add(a.OBJECTID)
    if (!Number.isFinite(centroid?.x) || !Number.isFinite(centroid?.y) ||
        centroid.x < -81.8 || centroid.x > -80.9 || centroid.y < 40.5 || centroid.y > 41.1)
      throw Error('Invalid Stark centroid')
  }
  return data.features.map(f => f.attributes)
}

// The sales service publishes a single composite situs. Keep the directional
// and any marked unit with the street, even for multi-word cities.
function saleAddress(raw) {
  const parts = clean(raw).toUpperCase().split(' ')
  const candidates = []
  for (let i = 2; i < parts.length - 3; i++) {
    if (!suffixes.some(s => s.toUpperCase() === parts[i])) continue
    let end = i + 1
    if (direction.test(parts[end])) end++
    if (/^(?:APT|UNIT|SUITE|STE|#)$/.test(parts[end])) end += 2
    else if (/^#/.test(parts[end])) end++
    const locality = parts.slice(end).join(' ')
    if (!/^[A-Z][A-Z '-]+?,? OH 4\d{4}(?:[- ]\d{4})?$/.test(locality) ||
        /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT)\b/.test(locality)) continue
    candidates.push(address(parts.slice(0, end).join(' '), locality))
  }
  if (candidates.length !== 1) throw Error('Ambiguous sales situs')
  return candidates[0]
}

function parse(data, id) {
  const rows = records(data, id)
  const site = saleAddress(rows[0].SITE_ADDRESS)
  const transfers = rows.map(a => {
    if (JSON.stringify(saleAddress(a.SITE_ADDRESS)) !== JSON.stringify(site))
      throw invalidSourceRecord;
    const stamp = a.TRANSFER_DATE
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(a.TRANSFER_DATE_TEXT))
    if (!m || m[3] !== a.SALE_YEAR || !Number.isSafeInteger(stamp) ||
        !Number.isSafeInteger(a.UpdatedDate) || stamp > a.UpdatedDate || stamp > Date.now())
      throw invalidSourceRecord;
    // The text date must agree with local midnight in Eastern standard or daylight time.
    const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    const midnight = Date.UTC(+m[3], +m[1] - 1, +m[2])
    if (day < '1800-01-01' || ['1899-12-30','1900-01-01','1970-01-01'].includes(day) ||
        new Date(midnight).toISOString().slice(0,10) !== day ||
        ![4,5].includes((stamp - midnight) / 3600000)) throw invalidSourceRecord;
    if (a.SALE_PRICE != null && (!Number.isFinite(a.SALE_PRICE) || a.SALE_PRICE < 0))
      throw Error('Invalid consideration')
    return {ownership_transfer_date: day,
      purchase_price_amount: a.NUMBER_OF_PARCELS === 1 && a.SALE_PRICE > 0 ? a.SALE_PRICE : undefined}
  })
  transfers.sort((x,y) => y.ownership_transfer_date.localeCompare(x.ownership_transfer_date))
  return {site, transfers}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARID
  const expected = query(id)
  const actual = req?.multiValueQueryString
  if (captures.length !== 1 || captures[0].name !== 'source' || req?.url !== url ||
      req.method !== 'GET' || !actual || Object.keys(actual).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => JSON.stringify(actual[k]) !== JSON.stringify(expected[k])))
    throw invalidSourceRecord;
  const parsed = parse(data, id)
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const property = {parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null}
  const {x, y} = data.features[0].centroid
  const location = {township: null, range: null, section: null, block: null, longitude: x, latitude: y}
  await emit('property', property)
  await emit('normalized_address', parsed.site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {name: 'Stark County Auditor ' + id, original_url: input.captures.sourceUrl.replaceAll('*','%2A')})
  await link('property_has_file', 'property', 'file')
  for (const [i, transfer] of parsed.transfers.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', transfer, key)
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
    }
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
