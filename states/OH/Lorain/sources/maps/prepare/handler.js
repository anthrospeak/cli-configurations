// Lorain County Auditor, Ownership Parcels ISSG. One current parcel per query.
const layer = 'https://maps.lcauditor.com/hosting/rest/services/ParcelFabric/Ownership_Parcels_ISSG/MapServer/1/query'
const valid = id => typeof id === 'string' && /^(?!00|99)\d{2}-\d{2}-\d{3}-\d{3}-\d{3}$/.test(id)
const query = id => ({
  where:["Parcel_Number='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json']
})
const clean = v => typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g,' ') : ''
const placeholder = /\b(?:UNASSIGNED|NOT NUMBERED|NOT PROVIDED|NOT KNOWN|NO NUMBER|NO HOUSE NUMBER|UNDEVELOPED|UNNAMED|UNK|UNKNOWN|NONE|NULL|UNDEFINED|UNAVAILABLE|UNDETERMINED|NONAME|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|ADDRESS|SITUS|VACANT|MULTIPLE|VARIOUS|TEST|TBD|TBA|PENDING|INVALID|PLACEHOLDER|UNNUMBERED|N\/?A|PO BOX|P O BOX|MISSING|REDACTED|WITHHELD|UNSPECIFIED|REAR LAND|NOT ON FILE)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing Rte Lk'.split(' ')

function situs(a) {
  const line = clean(a.Location_Address)
  const locality = clean(a.Location_City_State_Zip)
  const place = /^([A-Z]+(?:[ '-][A-Z]+)*),? OH (44\d{3})(?:-(\d{4}))?$/.exec(locality)
  if (!place || place[1] === 'OH' || placeholder.test(locality) || /^44[09]00$/.test(place[2]) ||
      placeholder.test(line) || !line) throw Error('Missing or invalid Lorain property address')
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
  if ((!unit && /\bCONDO/i.test(a.Land_Use_Name)) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1])))
    throw Error('Ambiguous property unit')
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const route = /^(?:ST RT|STATE ROUTE|US RT|US ROUTE) ([1-9]\d*[A-Z]?)$/.exec(words.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix && !route) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) || !words.length ||
      words.some((w,i) => direction.test(w) || !/^[A-Z0-9'-]*[A-Z][A-Z0-9'-]*$/.test(w) ||
        /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT|BOX)$/.test(w) ||
        (i > 0 && suffixes.some(s => s.toUpperCase() === w))))
    throw Error('Invalid or ambiguous Lorain street')
  return {
    street_number:number, street_name:words.join(' '), street_suffix_type:suffix,
    street_pre_directional_text:pre, street_post_directional_text:post,
    route_number:route?.[1] || null, unit_identifier:unit?.[1] || null,
    city_name:place[1], postal_code:place[2], plus_four_postal_code:place[3] || null,
    county_name:'Lorain', state_code:'OH', country_code:'US'
  }
}

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw Error('Expected one complete Lorain parcel')
  const a = data.features[0].attributes
  const pin = id.replaceAll('-', '')
  if (a.Parcel_Number !== id || a.PIN !== pin || a.Parcel_Number_U !== pin || a.RetiredByRecord_Last ||
      (a.Auditor_Link && a.Auditor_Link !== 'https://loraincountyauditor.gov/RealEstate/Default/lookup?number=' + id))
    throw Error('Conflicting or retired Lorain parcel')
  return {a, address:situs(a)}
}

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input,'parcel_id') || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const raw = input.parcel_id
  if (typeof raw !== 'string') throw Error('Expected parcel number as text')
  const id = raw.replace(/^(\d{2})(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3-$4-$5')
  if (!valid(id)) throw Error('Invalid Lorain parcel number')
  const reply = await tools.http.request({url:layer, method:'GET', multiValueQueryString:query(id)})
  if (reply.status !== 200) throw Error('Lorain parcel HTTP ' + reply.status)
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
