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
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(p))) throw invalidSourceRecord;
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
      throw invalidSourceRecord;
    const day = new Date(date).toISOString().slice(0,10)
    if (['1899-12-30','1900-01-01','1970-01-01'].includes(day) || rows.at(-1)?.day < day ||
        (price != null && (!Number.isFinite(price) || price < 0)) ||
        (count != null && (!Number.isInteger(count) || count < 0)))
      throw invalidSourceRecord;
    if (prefix === 'T1' && clean(a.INSTRUMENT) && clean(v('DEEDLINK')) &&
        clean(a.INSTRUMENT) !== clean(v('DEEDLINK'))) throw invalidSourceRecord;
    // Preserve recorded transfer dates, including exempt conveyances. No price allocation
    // is available when parcel count is missing or the deed covers several parcels.
    rows.push({prefix, day, price:count === 1 && price > 0 ? price : undefined})
  }
  return rows
}

function parcel(data,id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (a.PARCEL !== id || a.URL !== 'https://ontrac.lickingcounty.gov/?p=' + id)
    throw invalidSourceRecord;
  const address = site(clean(a.SITEADDR),clean(a.SITECITY),clean(a.SITEZIP))
  const street = [address.street_name,address.street_suffix_type?.toUpperCase()].filter(Boolean).join(' ')
  // The short field can omit directionals. The complete printed address controls.
  const short = [address.street_pre_directional_text,street,address.street_post_directional_text]
  if (address.street_number !== clean(a.SITEADDRNO) ||
      ![street,short.slice(0,2),short.slice(1),short].some(v =>
        (Array.isArray(v) ? v.filter(Boolean).join(' ') : v) === clean(a.SITESTREET)))
    throw invalidSourceRecord;
  if (clean(a.MUNICORP)) {
    if (bad.test(clean(a.MUNICORP)) || !/^[A-Z][A-Z '-]+$/.test(clean(a.MUNICORP)))
      throw Error('Invalid municipality')
    address.municipality_name = clean(a.MUNICORP)
  }
  const rows = transfers(a)
  if (!rows.length) throw invalidSourceRecord;
  return {a,address,rows}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL
  const {a,address,rows} = parcel(data,id)
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString, expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const link = (type,from,to) => writeRelationship({type,from,to,name:'rel_' + from + '_' + to})
  async function emit(type,value,name=type) {
    await writeJson(name,value)
    await link(type+'_has_source_http_request',name,'source_http_request')
  }
  await writeJson('source_http_request',request)
  await link('source_http_request_has_source_document','source_http_request',input.capture_documents.source)
  await emit('normalized_address',address)
  const original_url = input.captures.sourceUrl.replaceAll('*','%2A')
  await emit('file',{name:'Licking County GIS parcel ' + id, original_url})
  await emit('file',{name:'Licking County Auditor parcel '+id,original_url:a.URL},'file_auditor')
  const legal = a.LEGALDESC?.trim() || null
  const survey = /\bR(\d+) T(\d+)(?: S(\d+))?\b/.exec(legal)
  const lots = [...(legal || '').matchAll(/\bLOT (\d+[A-Z]?(?:(?: & |, )\d+[A-Z]?)*)\b/g)]
  const lot = lots.length ? lots.map(m => m[1]).join(' + ') : undefined
  await emit('property',{
    property_type:'LandParcel', parcel_identifier:id, property_legal_description_text:legal,
    subdivision:/^LOT \d+ /.test(legal) && /\bLOTS? \d+/.test(clean(a.PLATNAME2)) ? clean(a.PLATNAME1) || undefined : undefined,
    property_usage_type:['Residential','Commercial','Industrial','Agricultural'].includes(a.CLASS) ? a.CLASS : undefined,
    number_of_units:a.DWELLING === 'Single Family' ? 1 : undefined,
    build_status:a.YEARBUILT > 0 || a.SFLA > 0 || a.MKTIMPVAL > 0 ? 'Improved' : undefined,
    property_structure_built_year:a.YEARBUILT >= 1700 && a.YEARBUILT <= new Date().getUTCFullYear() ? a.YEARBUILT : undefined,
    livable_floor_area:a.SFLA >= 10 ? String(a.SFLA) : undefined
  })
  await link('property_has_address','property','normalized_address')
  await link('property_has_file','property','file')
  await link('property_has_file','property','file_auditor')
  const location = {township:survey?.[2] || null,range:survey?.[1] || null,
    section:survey?.[3] || /\bSEC (\d+)\b/.exec(legal)?.[1] || null,block:null,lot}
  await emit('location',location)
  await link('property_has_location','property','location')
  // Sales History allows only one direct property and file edge.
  for (const [i,row] of rows.entries()) {
    const key = 'sales_history_' + row.prefix.toLowerCase()
    await emit('sales_history',{ownership_transfer_date:row.day,purchase_price_amount:row.price},key)
    if (i === 0) {
      await link('property_has_sales_history','property',key)
      await link('sales_history_has_file',key,'file')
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
