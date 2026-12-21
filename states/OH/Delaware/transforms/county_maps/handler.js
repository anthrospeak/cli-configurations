const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

// Delaware County, Ohio Auditor's GIS Office. Reference only. No redistribution.
const layer = 'https://maps.delco-gis.org/arcgiswebadaptor/rest/services/AuditorGISWebsite/AuditorQuery_Search/MapServer/3/query'
const query = id => ({where:["PARCELID='" + id + "'"], outFields:['*'], returnGeometry:['false'],
  returnCentroid:['true'], outSR:['4326'], f:['json']})
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const {attributes:a, centroid} = data.features[0]
  const id = a.PARCELID
  if (!valid(id)) throw invalidSourceRecord;
  const words = clean(a.LSN).split(' ')
  const n = /^(?:NEW ALBANY|LEWIS CENTER|MAGNETIC SPRINGS|MOUNT GILEAD)$/.test(words.slice(-2).join(' ')) ? 2 : 1
  const city = words.splice(-n).join(' ')
  const address = site(words.join(' '),city)
  if (direction.test(city) || suffixes.some(s => s.toUpperCase() === city))
    throw Error('Missing situs city')
  if (centroid && (data.spatialReference?.wkid !== 4326 || !Number.isFinite(centroid.x) ||
      !Number.isFinite(centroid.y) || centroid.x >= -82.65 || centroid.x <= -83.35 ||
      centroid.y <= 40.05 || centroid.y >= 40.51)) throw Error('Invalid Delaware County centroid')
  return {a, address, id, centroid}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const {id, address, a, centroid} = parse(JSON.parse(await readCapture('source')))
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => q[k]?.length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document','source_http_request',input.capture_documents.source)
  await emit('normalized_address', address)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')

  const built = Number.isInteger(a.YearBuilt) && a.YearBuilt >= 1700 && a.YearBuilt <= new Date().getUTCFullYear()
    ? a.YearBuilt : undefined
  await emit('property', {property_type:'LandParcel', parcel_identifier:id,
    property_legal_description_text:null, property_structure_built_year:built,
    livable_floor_area:a.FinishedLivingArea > 0 ? String(a.FinishedLivingArea) : undefined,
    build_status:a.FinishedLivingArea > 0 ? 'Improved' : undefined})
  await link('property_has_address','property','normalized_address')
  await emit('parcel', {parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  await emit('location', {township:null, range:null, section:null, block:null,
    longitude:centroid?.x ?? null, latitude:centroid?.y ?? null})
  await link('property_has_location','property','location')
  await emit('file', {name:'Delaware Auditor parcel ' + id, original_url})
  await link('property_has_file','property','file')
  if (a.PHOTO_URL && new RegExp('^https://files[.]delco-gis[.]org/photos/' + id + '(?:_[A-Za-z0-9_]+)?[.]jpg$').test(a.PHOTO_URL)) {
    await emit('file', {name:'Delaware parcel photograph ' + id, original_url:a.PHOTO_URL}, 'file_photo')
    await link('property_has_file','property','file_photo')
  }
  if (Number.isFinite(a.Acres) && a.Acres > 0) {
    await emit('lot', {lot_size_acre:a.Acres, lot_area_sqft:null,
      lot_type:a.Acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null,
      fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
      driveway_condition:null, lot_condition_issues:null})
    await link('property_has_lot','property','lot')
  }
  // No year is supplied for MKT_Tot_Total, nor any allocation for a sale.
  if (a.SaleDate != null && a.SaleDate !== 0) {
    const stamp = a.SaleDate
    if (!Number.isSafeInteger(stamp) || stamp % 86400000 || stamp < Date.UTC(1800,0,1) || stamp > Date.now())
      throw invalidSourceRecord;
    const day = new Date(stamp).toISOString().slice(0,10)
    if (day === '1899-12-30' || day === '1900-01-01') throw Error('Placeholder date')
    await emit('sales_history',{ownership_transfer_date:day})
    await link('property_has_sales_history','property','sales_history')
  }
  const owner = clean(a.OWNERNME1)
  if (/^.+ (?:LLC|INC|LTD|CORP|LLP)\.?$/.test(owner) && !/ & | ET AL /.test(owner) && !bad.test(owner)) {
    await emit('company', {name:a.OWNERNME1.trim(), sunbiz_document_number:null})
    await link('company_has_property','company','property')
  }
  // The deed field uses surname first. Retain the explicit lead owner's name
  // only when a co-owner follows the same initial format. No inferred surnames.
  const person = /^([A-Z]{2,}) ([A-Z]{2,}) ([A-Z]) & [A-Z]{2,} [A-Z]$/.exec(owner)
  if (person && !bad.test(owner) && !/\b(?:TRUST|TRUSTEES?|LLC|INC|BANK|ESTATE|ET AL)\b/.test(owner)) {
    const title = v => v[0] + v.slice(1).toLowerCase()
    await emit('person',{first_name:title(person[2]), middle_name:person[3], last_name:title(person[1]),
      birth_date:null, prefix_name:null, suffix_name:null, us_citizenship_status:null, veteran_status:null})
    await link('person_has_property','person','property')
  }
  // Assessor counts identify bedrooms and bathrooms within finished living
  // space. Do not assign floors, fixtures, individual areas or primary status.
  if (Number.isInteger(a.FinishedLivingArea) && a.FinishedLivingArea > 0) {
    const defaults = {
      flooring_material_type:null, size_square_feet:null, has_windows:null,
      window_design_type:null, window_material_type:null, window_treatment_type:null,
      is_finished:true, furnished:null, paint_condition:null, flooring_wear:null,
      clutter_level:null, visible_damage:null, countertop_material:null, cabinet_style:null,
      fixture_finish_quality:null, design_style:null, natural_light_quality:null, decor_elements:null,
      pool_type:null, pool_equipment:null, spa_type:null, safety_features:null, view_type:null,
      lighting_features:null, condition_issues:null, is_exterior:false, pool_condition:null,
      pool_surface_type:null, pool_water_quality:null
    }
    let index = 0
    for (const [space_type, count] of [['Bedroom',a.BedroomCount],
      ['Full Bathroom',a.FulBathCount]]) {
      if (count == null) continue
      if (!Number.isInteger(count) || count < 0 || count > 100) throw Error('Invalid room count')
      for (let room = 1; room <= count; room++) {
        const ref = 'layout_' + (++index)
        await emit('layout', {...defaults, space_type, space_type_index:String(index)}, ref)
        await link('property_has_layout','property',ref)
      }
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
