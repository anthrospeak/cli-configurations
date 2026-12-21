const layer = 'https://gis.cuyahogacounty.gov/server/rest/services/CCFO/Parcel_Fabric_Taxparcels/FeatureServer/0/query'
const where = id => "parcel_id='" + id + "'"
const validId = id => typeof id === 'string' && /^\d{8}[A-Z0-9]?$/.test(id) && !/^0+$/.test(id)

function parcel(data, id) {
  if (!validId(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Cuyahoga parcel')
  const a = data.features[0].attributes
  if (a?.parcel_id !== id || (a.parcelpin && a.parcelpin !== id))
    throw Error('Conflicting parcel identifiers')
  const number = clean(a.parcel_addr), street = clean(a.parcel_street), unit = clean(a.parcel_unit)
  const city = clean(a.parcel_city), zip = clean(a.parcel_zip)
  const main = [number, clean(a.parcel_predir), street, clean(a.parcel_suffix)].filter(Boolean).join(' ')
  const address = site(main + (unit ? ' #' + unit : ''), city, zip)
  const full = clean(a.par_addr_all).replace(/\s*,\s*/g,' ').replace(/ (?:UNIT |APT |STE |# ?)/,' #')
  if (address.street_number !== number || address.street_name !== street ||
      address.street_pre_directional_text !== (clean(a.parcel_predir) || null) ||
      (full && full !== [main, unit && '#' + unit, city, 'OH', zip].filter(Boolean).join(' ')))
    throw Error('Conflicting parcel addresses')
  return {a, address}
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city, zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[3]) || placeholder.test(line) || !/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city) ||
      (zip && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Missing or invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw Error('Ambiguous street')
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Cuyahoga', state_code: 'OH', country_code: 'US'
  }
}

async function acquireParcel({input, tools, params}) {
  if (!input || Object.keys(input).length !== 1 || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only a parcel_id string is accepted')
  const response = await tools.http.request({
    url: layer, method: 'GET', multiValueQueryString: {
      where: [where(input.parcel_id)], outFields: ['*'], returnGeometry: ['false'], returnCentroid: ['true'], outSR: ['4326'], f: ['json']
    }
  })
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
  await tools.capture.save('source', response)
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
