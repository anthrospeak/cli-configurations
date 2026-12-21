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
    throw Error('Invalid or conflicting Butler situs')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw Error('Ambiguous street name')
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
    throw Error('Expected one matching Butler parcel')
  const c = feature.centroid
  if (data.spatialReference?.wkid !== 4326 || !Number.isFinite(c?.x) || !Number.isFinite(c?.y) ||
      c.x < -85 || c.x > -84 || c.y < 39 || c.y > 40)
    throw Error('Invalid parcel centroid')
  if (a.ACRES != null && (!Number.isFinite(a.ACRES) || a.ACRES < 0))
    throw Error('Invalid acreage')
  return { a, site: address(a.LOCATION), c }
}

async function acquireParcel({input, tools, params}) {
  const id = input?.parcel_id
  if (Object.keys(input || {}).join() !== 'parcel_id' || typeof id !== 'string' ||
      !pinPattern.test(id) || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const reply = await tools.http.request({
    url, method: 'GET', multiValueQueryString: {
      where: [where(id)], outFields: ['*'], returnGeometry: ['false'], returnCentroid: ['true'], outSR: ['4326'], f: ['json']
    }
  })
  if (reply.status !== 200) throw Error('Engineer HTTP ' + reply.status)
  parcel(reply.json(), id)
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
