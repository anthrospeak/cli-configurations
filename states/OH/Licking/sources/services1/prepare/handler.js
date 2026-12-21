// Licking County GIS, Parcels_LickingOH. A static snapshot with three transfer slots.
const layer = 'https://services1.arcgis.com/iUtb2L01aPkOaIXu/arcgis/rest/services/Parcels_LickingOH/FeatureServer/0/query'
const query = id => ({where:["PARCEL='" + id + "'"], outFields:['*'], returnGeometry:['true'], returnCentroid:['true'], outSR:['4326'], f:['json']})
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

function transfers(a) {
  const rows = []
  for (const prefix of ['T1','T2','T3']) {
    const v = field => a[prefix+field]
    const date = v('DATE'), price = v('SALEAMT'), count = v('PARCELS')
    if (date == null && ['FROM','TO','SALEAMT','PARCELS','DEEDLINK','DEEDTYPE','XFERTYPE','VALID']
        .every(field => v(field) == null || v(field) === '')) continue
    if (!Number.isSafeInteger(date) || date % 86400000 || date < Date.UTC(1800,0,1) || date > Date.now())
      throw Error('Missing or invalid transfer date')
    const day = new Date(date).toISOString().slice(0,10)
    if (['1899-12-30','1900-01-01','1970-01-01'].includes(day) || rows.at(-1)?.day < day ||
        (price != null && (!Number.isFinite(price) || price < 0)) ||
        (count != null && (!Number.isInteger(count) || count < 0)))
      throw Error('Conflicting transfer data')
    if (prefix === 'T1' && clean(a.INSTRUMENT) && clean(v('DEEDLINK')) &&
        clean(a.INSTRUMENT) !== clean(v('DEEDLINK'))) throw Error('Instrument mismatch')
    // Preserve recorded transfer dates, including exempt conveyances. No price allocation
    // is available when parcel count is missing or the deed covers several parcels.
    rows.push({prefix, day, price:count === 1 && price > 0 ? price : undefined})
  }
  return rows
}

function parcel(data,id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw Error('Expected one complete Licking County parcel')
  const a = data.features[0].attributes
  if (a.PARCEL !== id || a.URL !== 'https://ontrac.lickingcounty.gov/?p=' + id)
    throw Error('Parcel identifier mismatch')
  const address = site(clean(a.SITEADDR),clean(a.SITECITY),clean(a.SITEZIP))
  const street = [address.street_name,address.street_suffix_type?.toUpperCase()].filter(Boolean).join(' ')
  // The short field can omit directionals. The complete printed address controls.
  const short = [address.street_pre_directional_text,street,address.street_post_directional_text]
  if (address.street_number !== clean(a.SITEADDRNO) ||
      ![street,short.slice(0,2),short.slice(1),short].some(v =>
        (Array.isArray(v) ? v.filter(Boolean).join(' ') : v) === clean(a.SITESTREET)))
    throw Error('Situs components disagree')
  if (clean(a.MUNICORP)) {
    if (bad.test(clean(a.MUNICORP)) || !/^[A-Z][A-Z '-]+$/.test(clean(a.MUNICORP)))
      throw Error('Invalid municipality')
    address.municipality_name = clean(a.MUNICORP)
  }
  const rows = transfers(a)
  return {a,address,rows}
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
