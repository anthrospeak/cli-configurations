// Ohio Geographically Referenced Information Program, Statewide Parcels Public View
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const query = id => ({where:["County='Licking' AND LocalParcelID='" + id.replace(/\D/g,'') + "'"], outFields:['*'],
  returnGeometry:['true'], returnCentroid:['true'], outSR:['4326'], f:['json']})
const valid = id => typeof id === 'string' && /^(?!000-|999-)\d{3}-\d{6}-\d{2}\.\d{3}$/.test(id)
const clean = s => typeof s === 'string' ? s.trim().replace(/\s+/g,' ').toUpperCase() : ''
const bad = /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED|UNDETERMINED|NOT PROVIDED|INVALID)\b/
const directions = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line,city,zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      bad.test(city) || !/^43\d{3}(?:-\d{4})?$/.test(zip))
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
    route_number:null, city_name:city, postal_code:zip.slice(0,5), plus_four_postal_code:zip.slice(6) || null,
    county_name:'Licking', state_code:'OH', country_code:'US'
  }
}

const parsedId = a => a?.LocalParcelID?.replace(/^(\d{3})(\d{6})(\d{2})(\d{3})$/,'$1-$2-$3.$4')
function parcel(data,id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw Error('Expected one complete Licking County parcel')
  const a = data.features[0].attributes
  const local = id.replace(/\D/g,'')
  if (a.County !== 'Licking' || a.LocalParcelID !== local || a.StateParcelID !== '39089-'+local ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://www.lickingcountyohio.us/?p='+id))
    throw Error('Conflicting county, state or local parcel ID')
  // The Licking rows print the municipality and ZIP twice. Require agreement.
  const m = /^(.+), OH (43\d{3}(?:-\d{4})?) ([A-Z][A-Z '-]+) (43\d{3}(?:-\d{4})?)$/.exec(clean(a.SitusAddressAll))
  if (!m || m[2] !== m[4] || !m[1].endsWith(' '+m[3])) throw Error('Conflicting or incomplete situs')
  const address = site(m[1].slice(0,-m[3].length-1),m[3],m[2])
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
