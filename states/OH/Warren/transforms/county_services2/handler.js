// Ohio Geographically Referenced Information Program, Statewide Parcels Public View.
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const cama = layer.replace('/0/query', '/1/query')
const valid = id => typeof id === 'string' && /^(?!0{11})\d{11}$/.test(id)
const query = id => ({
  where: ["County='Warren' AND LocalParcelID='" + id + "'"], outFields: ['*'],
  returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
// Some Warren land records omit leading zeros in both CAMA keys.
const local = id => id.replace(/^0+/, '')
const detail = id => ({
  where: ["County='Warren' AND StateParcelID IN ('39165-" + id + "','39165-" + local(id) + "')"],
  outFields:['*'], returnGeometry:['false'], f:['json']
})
const invalid = /\b(?:UNASSIGNED|NOT NUMBERED|NOT PROVIDED|NOT KNOWN|NO NUMBER|NO HOUSE NUMBER|UNDEVELOPED|UNNAMED|UNK|UNKNOWN|NONE|NULL|UNDEFINED|UNAVAILABLE|UNDETERMINED|NONAME|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|ADDRESS|SITUS|VACANT|MULTIPLE|VARIOUS|TEST|TBD|TBA|PENDING|INVALID|PLACEHOLDER|UNNUMBERED|N\/?A|PO BOX|P O BOX|MISSING|REDACTED|WITHHELD|UNSPECIFIED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing'.split(' ')

function situs(raw, condo) {
  if (typeof raw !== 'string') throw Error('Missing Warren situs')
  let line = raw.toUpperCase().trim().replace(/\s+/g, ' ')
  if (invalid.test(line)) throw Error('Placeholder Warren situs')
  // Some records end at the street. Never substitute the mailing city or ZIP.
  const zip = / (45\d{3})(?:-(\d{4}))?$/.exec(line)
  let city = null
  if (zip) {
    const text = line.slice(0, zip.index)
    // Only accept a clearly separated city after the street or unit.
    const tail = /\s{2,}([A-Z]+(?:[ '-][A-Z]+)*)\s+45\d{3}(?:-\d{4})?$/.exec(raw.trim().toUpperCase())
    const afterUnit = /(?:\d|#\w+) ([A-Z]+(?:[ '-][A-Z]+)*)$/.exec(text)
    city = tail?.[1] || afterUnit?.[1]
    if (!city || zip[1] === '45000' || /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|OH)\b/.test(city) || direction.test(city) ||
        suffixes.some(s => city.endsWith(' ' + s.toUpperCase())))
      throw invalidSourceRecord;
    line = text.slice(0, -city.length - 1)
  }
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
    || (condo && / (\d+(?:[-/]\d+)*[A-Z]?)$/.exec(line))
  if (unit) line = line.slice(0, unit.index)
  if ((condo && !unit) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1]))) throw invalidSourceRecord;
  const words = line.split(' ')
  const number = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (words.some((w, i) => i > 0 && suffixes.some(s => s.toUpperCase() === w)) ||
      !/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}$/.test(number) || !words.length ||
      words.some(w => direction.test(w) || !/^[A-Z0-9'-]*[A-Z][A-Z0-9'-]*$/.test(w) ||
        /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT|BOX)$/.test(w)))
    throw invalidSourceRecord;
  return {
    street_number: number, street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null, city_name: city, postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null, county_name: 'Warren', state_code: 'OH', country_code: 'US'
  }
}

function record(data, id, isDetail = false) {
  const a = data.features?.[0]?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      a?.County !== 'Warren' || (a.LocalParcelID !== id && !(isDetail && a.LocalParcelID === local(id))) ||
      a.StateParcelID !== '39165-' + a.LocalParcelID ||
      (isDetail && a.Name !== '39165 | ' + a.LocalParcelID))
    throw invalidSourceRecord;
  return a
}
const within = (x,y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -84.38 && x < -83.93 && y > 39.23 && y < 39.61
function parcel(data,id) {
  const a = record(data,id)
  const {centroid,geometry} = data.features[0]
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !within(centroid?.x,centroid?.y) || !geometry?.rings?.length ||
      geometry.rings.some(r => r.length < 4 || JSON.stringify(r[0]) !== JSON.stringify(r.at(-1)) ||
        r.some(([x,y]) => !within(x,y))) || !Number.isFinite(a.Shape__Area) || a.Shape__Area <= 0 ||
      (a.CAMADataSite && !/^https:\/\/auditor\.warrencountyohio\.gov\/PropertySearch\/Summary\/Index\?account_nbr=\d*$/.test(a.CAMADataSite)))
    throw invalidSourceRecord;
  return {a,centroid,rings:geometry.rings}
}
function check(a, b) {
  if (b && ['StateLUC','SitusAddressAll','LandArea','LandArea_PY'].some(k => a[k] != null && a[k] !== b[k]))
    throw Error('Ohio parcel and CAMA disagree')
  const row = b || a
  const use = row.StateLUC || ''
  return {address:situs(row.SitusAddressAll, /^550:|\bCONDO/i.test(use)), use}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const captures = input.captures.captures
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.LocalParcelID
  const {a,centroid,rings} = parcel(data,id)
  const second = a.SitusAddressAll == null
  if (captures.length !== (second ? 2 : 1)) throw invalidSourceRecord;
  const b = second && record(JSON.parse(await readCapture('cama')),id,true)
  const {address,use} = check(a,b)
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_to_' + to})
  const refs = second ? ['parcel','cama'] : ['parcel']
  async function emit(type, value, sources, key = type) {
    await writeJson(key,value)
    for (const ref of sources) await link(type + '_has_source_http_request',key,'source_http_request_' + ref)
  }
  for (const ref of refs) {
    const request = captures.find(c => c.name === ref)?.request
    const q = request?.multiValueQueryString
    const url = ref === 'parcel' ? layer : cama
    const expected = ref === 'parcel' ? query(id) : detail(id)
    if (request?.url !== url || request.method !== 'GET' || request.body != null || !q ||
        Object.keys(q).length !== Object.keys(expected).length ||
        Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])))
      throw Error('Ohio Warren County request mismatch')
    const name = 'source_http_request_' + ref
    await writeJson(name,request)
    await link('source_http_request_has_source_document',name,input.capture_documents[ref])
    const original_url = url + '?' + Object.entries(expected)
      .map(([key,[v]]) => key + '=' + encodeURIComponent(v).replaceAll('(','%28').replaceAll(')','%29').replaceAll("'",'%27').replaceAll('*','%2A')).join('&')
    await emit('file',{name:'Ohio OGRIP ' + ref + ' ' + a.StateParcelID,original_url},[ref],'file_' + ref)
  }
  const usage = {Res:'Residential', Com:'Commercial', Ind:'Industrial', Agr:'Agricultural'}
  const category = /^\d{3}: (Res|Com|Ind|Agr)-/.exec(use)?.[1]
  const single = use === '510: Res-Single Family'
  await emit('property', {parcel_identifier:id, property_type:'LandParcel', property_legal_description_text:null,
    property_usage_type:usage[category], number_of_units:single ? 1 : undefined,
    number_of_units_type:single ? 'One' : undefined,
    build_status:single ? 'Improved' : use === '500: Res-Vacant Land' ? 'VacantLand' : undefined},refs)
  for (const ref of refs) await link('property_has_file','property','file_' + ref)
  await emit('parcel',{parcel_identifier:id},['parcel'])
  await link('property_has_parcel','property','parcel')
  await emit('normalized_address',address,[second ? 'cama' : 'parcel'])
  await link('property_has_address','property','normalized_address')
  await emit('location',{longitude:centroid.x,latitude:centroid.y, township:null,range:null,section:null,block:null},['parcel'])
  await link('property_has_location','property','location')
  if (rings.length === 1) {
    await emit('geometry',{polygon:rings[0].map(([longitude,latitude]) => ({longitude,latitude}))},['parcel'])
    await link('parcel_has_geometry','parcel','geometry')
  }
  // Shape__Area is in native square feet. LandArea has no unit in the service metadata.
  if (!/^550:|\bCONDO/i.test(use) && a.Shape__Area >= 1) {
    await emit('lot',{lot_area_sqft:Math.round(a.Shape__Area),
      lot_type:a.Shape__Area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null,
      fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
      driveway_condition:null, lot_condition_issues:null},refs)
    await link('property_has_lot','property','lot')
  }
  if (/account_nbr=[1-9]\d*$/.test(a.CAMADataSite)) {
    await emit('file',{name:'Warren County Auditor parcel ' + id,original_url:a.CAMADataSite},['parcel'],'file_auditor')
    await link('property_has_file','property','file_auditor')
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
