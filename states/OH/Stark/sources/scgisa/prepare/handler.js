const url = 'https://scgisa.starkcountyohio.gov/arcgis/rest/services/Auditor/StarkCountyParcels/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^[0-9]{7,8}$/.test(id) && !/^0+$/.test(id)
const query = id => ({
  where: ["PIN='" + id + "'"], outFields: ['*'], returnGeometry: ['false'],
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
    if (a?.PIN !== id || !Number.isSafeInteger(a.OBJECTID) || seen.has(a.OBJECTID))
      throw Error('Wrong parcel or duplicate record')
    seen.add(a.OBJECTID)
    if (!Number.isFinite(centroid?.x) || !Number.isFinite(centroid?.y) ||
        centroid.x < -81.8 || centroid.x > -80.9 || centroid.y < 40.5 || centroid.y > 41.1)
      throw Error('Invalid Stark centroid')
  }
  return data.features.map(f => f.attributes)
}

function parse(data, id) {
  const rows = records(data, id)
  if (rows.length !== 1 || rows[0].ROLL_TYPE !== 'RP_OH') throw Error('Expected one real property parcel')
  const a = rows[0]
  const [street, unit, locality, full] = [a.SITE_ADDRESS1, a.SITE_ADDRESS2, a.SITE_ADDRESS3, a.SITE_ADDRESS]
    .map(v => clean(v).toUpperCase())
  const line = [street, unit].filter(Boolean).join(' ')
  if (unit && !/^(?:APT |UNIT |SUITE |STE |# ?)[A-Z0-9-]+$/.test(unit))
    throw Error('Unidentified second address line')
  if (full !== line + ' ' + locality.replace(',', '').replace(/-(\d{4})$/, ' $1'))
    throw Error('Conflicting property addresses')
  return {a, site: address(line, locality)}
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
