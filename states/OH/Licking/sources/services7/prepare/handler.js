// PataskalaAdmin, Licking County Parcels Public
const layer = 'https://services7.arcgis.com/koWQgqubB6fcogq8/arcgis/rest/services/Licking_County_Parcels_Public/FeatureServer/0/query'
const query = id => ({where:["FORMATTEDA='" + id + "'"], outFields:['*'],
  returnGeometry:['true'], returnCentroid:['true'], outSR:['4326'], f:['json']})
const valid = id => typeof id === 'string' && /^(?!000-|999-)\d{3}-\d{6}-\d{2}\.\d{3}$/.test(id)
const clean = s => typeof s === 'string' ? s.trim().replace(/\s+/g,' ').toUpperCase() : ''
const bad = /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED|UNDETERMINED|NOT PROVIDED|INVALID)\b/
const directions = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) )
    throw Error('Missing or invalid Licking County situs')
  const parts = m[2].split(' ')
  const post = directions.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  else if (parts.length < 2 || parts.some(p => !/^[A-Z'-]{2,}$/.test(p) ||
      suffixes.some(s => s.toUpperCase() === p))) throw Error('Unresolved street suffix or unit')
  const pre = parts.length > 1 && directions.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(p => directions.test(p) || !/[A-Z]/.test(p) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(p))) throw Error('Ambiguous street')
  return {
    street_number:m[1], street_name:parts.join(' '), street_suffix_type:suffix || null,
    street_pre_directional_text:pre, street_post_directional_text:post, unit_identifier:m[3] || null,
    route_number:null, city_name:null, postal_code:null, plus_four_postal_code:null,
    county_name:'Licking', state_code:'OH', country_code:'US'
  }
}

const parsedId = a => a?.FORMATTEDA
function parcel(data,id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw Error('Expected one complete Licking County parcel')
  const a = data.features[0].attributes
  if (a.FORMATTEDA !== id || clean(a.AUD_PIN).replace(/^0+/,'') !== id.replace(/\D/g,'').replace(/^0+/,''))
    throw Error('Conflicting local parcel or auditor PIN')
  const address = site(clean(a.STREET1))
  if (clean(a.STREET1) !== clean(a.STR_NO1)+' '+clean(a.STR_NAME1) ||
      address.street_number !== clean(a.STR_NO1) || [a.STREET2,a.STR_NO2,a.STR_NAME2].some(clean))
    throw Error('Conflicting or multiple street addresses')
  return {a,address}
}

async function acquireParcel({input,params,tools}) {
  if (Array.isArray(input) || Object.keys(input ?? {}).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params ?? {}).length)
    throw Error('Only a Licking County parcel_id string is permitted')
  const id = input.parcel_id
  const reply = await tools.http.request({method:'GET',url:layer,multiValueQueryString:query(id)})
  if (reply.status !== 200) throw Error('Licking County GIS HTTP ' + reply.status)
  parcel(reply.json(),id)
  await tools.capture.save('source',reply)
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
