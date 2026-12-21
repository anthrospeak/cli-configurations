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
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(p))) throw invalidSourceRecord;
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
      data.features.length !== 1) throw invalidSourceRecord;
  const a = data.features[0].attributes
  const local = id.replace(/\D/g,'')
  if (a.County !== 'Licking' || a.LocalParcelID !== local || a.StateParcelID !== '39089-'+local ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://www.lickingcountyohio.us/?p='+id))
    throw invalidSourceRecord;
  // The Licking rows print the municipality and ZIP twice. Require agreement.
  const m = /^(.+), OH (43\d{3}(?:-\d{4})?) ([A-Z][A-Z '-]+) (43\d{3}(?:-\d{4})?)$/.exec(clean(a.SitusAddressAll))
  if (!m || m[2] !== m[4] || !m[1].endsWith(' '+m[3])) throw Error('Conflicting or incomplete situs')
  const address = site(m[1].slice(0,-m[3].length-1),m[3],m[2])
  return {a,address}
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = parsedId(data.features?.[0]?.attributes)
  const {a,address} = parcel(data,id)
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
  await emit('file',{name:'OGRIP statewide parcel ' + id, original_url})
  const code = clean(a.StateLUC).match(/^\d{3}: (RES|AGR|COM|IND)-/)?.[1]
  const usage = {RES:'Residential',AGR:'Agricultural',COM:'Commercial',IND:'Industrial'}
  await emit('property',{property_type:'LandParcel',parcel_identifier:id,
    property_legal_description_text:null,property_usage_type:usage[code]})
  if (a.CAMADataSite) {
    await emit('file',{name:'Licking County Auditor parcel '+id,original_url:a.CAMADataSite},'file_auditor')
    await link('property_has_file','property','file_auditor')
  }
  const acreage = a.LandArea, sqft = Math.round(a.Shape__Area)
  const location = {township:null,range:null,section:null,block:null}
  const {geometry,centroid} = data.features[0]
  const inside = (x,y) => Number.isFinite(x) && Number.isFinite(y) &&
    x > -82.81 && x < -82.15 && y > 39.88 && y < 40.31
  if (data.spatialReference?.wkid !== 4326 || !inside(centroid?.x,centroid?.y))
    throw Error('Invalid Licking County centroid')
  await emit('location',{...location,latitude:centroid.y,longitude:centroid.x})
  await link('property_has_location','property','location')
  await emit('parcel',{parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  if (geometry?.rings?.length === 1) {
    const ring = geometry.rings[0]
    if (ring.length < 4 || ring.some(([x,y]) => !inside(x,y)) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw invalidSourceRecord;
    await emit('geometry',{polygon:ring.map(([longitude,latitude]) => ({longitude,latitude}))})
    await link('parcel_has_geometry','parcel','geometry')
  }

  await link('property_has_file','property','file')
  await link('property_has_address','property','normalized_address')
  if (acreage > 0 || sqft > 0) {
    await emit('lot',{...blankLot,lot_size_acre:acreage > 0 ? acreage : undefined,lot_area_sqft:sqft || null})
    await link('property_has_lot','property','lot')
  }
}

const blankLot = {
  lot_type:null, lot_length_feet:null, lot_width_feet:null, lot_area_sqft:null,
  landscaping_features:null, view:null, fencing_type:null, fence_height:null, fence_length:null,
  driveway_material:null, driveway_condition:null, lot_condition_issues:null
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
