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
    throw Error('Missing or invalid Stark property address')
  const words = street[2].split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => direction.test(w) || !/[A-Z1-9]/.test(w) ||
    /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(w))) throw Error('Ambiguous street')
  return {
    street_number: street[1], street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: street[3] || null,
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    route_number: null, county_name: 'Stark', state_code: 'OH', country_code: 'US'
  }
}

function records(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || data.spatialReference?.wkid !== 4326) throw Error('Missing or incomplete Stark results')
  const seen = new Set()
  for (const {attributes: a, centroid} of data.features) {
    if (a?.PARID !== id || !Number.isSafeInteger(a.OBJECTID) || seen.has(a.OBJECTID))
      throw Error('Wrong parcel or duplicate record')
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
      throw Error('Conflicting transfer addresses')
    const stamp = a.TRANSFER_DATE
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(a.TRANSFER_DATE_TEXT))
    if (!m || m[3] !== a.SALE_YEAR || !Number.isSafeInteger(stamp) ||
        !Number.isSafeInteger(a.UpdatedDate) || stamp > a.UpdatedDate || stamp > Date.now())
      throw Error('Missing or conflicting transfer date')
    // The text date must agree with local midnight in Eastern standard or daylight time.
    const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    const midnight = Date.UTC(+m[3], +m[1] - 1, +m[2])
    if (day < '1800-01-01' || ['1899-12-30','1900-01-01','1970-01-01'].includes(day) ||
        new Date(midnight).toISOString().slice(0,10) !== day ||
        ![4,5].includes((stamp - midnight) / 3600000)) throw Error('Invalid transfer date')
    if (a.SALE_PRICE != null && (!Number.isFinite(a.SALE_PRICE) || a.SALE_PRICE < 0))
      throw Error('Invalid consideration')
    return {ownership_transfer_date: day,
      purchase_price_amount: a.NUMBER_OF_PARCELS === 1 && a.SALE_PRICE > 0 ? a.SALE_PRICE : undefined}
  })
  transfers.sort((x,y) => y.ownership_transfer_date.localeCompare(x.ownership_transfer_date))
  return {site, transfers}
}

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only a Stark parcel_id string is accepted')
  const reply = await tools.http.request({url, method: 'GET', multiValueQueryString: query(input.parcel_id)})
  if (reply.status !== 200) throw Error('Stark County HTTP ' + reply.status)
  parse(reply.json(), input.parcel_id)
  await tools.capture.save('source', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
