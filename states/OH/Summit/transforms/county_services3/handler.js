const valid = id => typeof id === 'string' && /^[0-9]{7}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED|REDACTED|UNDETERMINED)\b/
function address(line, unit) {
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && inline !== unit) throw invalidSourceRecord;
  unit = inline || unit || null
  if (invalid.test(line + ' ' + (unit || '')) || (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(unit))))
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg Ctr'.split(' ')
  const end = words.pop()
  const suffix = types.find(t => t.toUpperCase() === end)
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !suffix || !words.length ||
      words.some(w => !/^[A-Z0-9.'-]+$/.test(w) || !/[A-Z]/.test(w) || dir.test(w) ||
        /^(APT|UNIT|STE|SUITE|BLDG|LOT|AND|OR|FLOOR|RM)$/.test(w)))
    throw invalidSourceRecord;
  return {street_number:number, street_pre_directional_text:pre, street_name:words.join(' '),
    street_suffix_type:suffix, street_post_directional_text:post, unit_identifier:unit,
    route_number:null, city_name:null, county_name:'Summit', state_code:'OH', country_code:'US',
    postal_code:null, plus_four_postal_code:null}
}

const url = 'https://services3.arcgis.com/3Ukh5HzAdI6WZ3KP/arcgis/rest/services/Parcels_07162026/FeatureServer/0/query'
const query = id => ({where:["parcelid='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json']})

function parcel(data, id) {
  const feature = data.features?.[0]
  const row = feature?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      row?.parcelid !== id || row.lowparcelid !== id || clean(row.building) ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326)
    throw invalidSourceRecord;
  const site = address(clean(row.siteaddress).toUpperCase(), clean(row.unit).toUpperCase())
  const rings = feature.geometry?.rings
  if (rings?.length !== 1 || rings[0].length < 4 || JSON.stringify(rings[0][0]) !== JSON.stringify(rings[0].at(-1)))
    throw invalidSourceRecord;
  const polygon = rings[0].map(([longitude, latitude]) => {
    if (![longitude,latitude].every(Number.isFinite) || longitude < -82 || longitude > -81 || latitude < 40.8 || latitude > 41.5)
      throw invalidSourceRecord;
    return {longitude, latitude}
  })
  return {row, site, polygon}
}

function amount(s) {
  if (!/^-?\$?(?:\d{1,3}(?:,\d{3})+|\d+|(?=\.))(?:\.\d+)?$/.test(s)) throw Error('Invalid amount ' + s)
  const v = Number(s.replace(/[$,]/g,''))
  if (!Number.isFinite(v)) throw Error('Non-numeric amount')
  return v
}
function yearOf(v) {
  if (!v) return undefined
  if (!/^\d{4}$/.test(v) || +v < 1700 || +v > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  return +v
}
function writer(input, writeJson, writeRelationship) {
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_to_' + to})
  async function emit(type, key, facts, ...refs) {
    await writeJson(key, facts)
    for (const ref of refs) await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
  }
  async function source(key, name, request, title, original_url) {
    const id = 'source_http_request_' + key
    await writeJson(id, request)
    await link('source_http_request_has_source_document', id, input.capture_documents[name])
    await emit('file', 'file_' + key, {name:title, original_url}, key)
  }
  return {emit, link, source}
}

function party(text) {
  if (!text || /\b(?:TR|TRUST|TRUSTEE|ESTATE|HEIRS|ET ?AL|C\/O|REDACTED|SURV|UNKNOWN)\b/.test(text)) return
  if (/\b(?:LLC|INC|LTD|CORP|COMPANY|CO|CORPORATION)\.?$/.test(text) &&
      !/\b(?:LLC|INC|LTD|CORP|CO|COMPANY)\b.+\b(?:AND|&|LLC|LTD|INC|CORP)\b/.test(text))
    return ['company', {name:text, sunbiz_document_number:null}]
  const m = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: (II|III|IV))?$/.exec(text)
  if (!m || /\b(?:AND|OR|OF|CITY|STATE|DEPARTMENT|BOARD|COUNTY|FEDERAL|NATIONAL|UNITED|BANK|HOUSING|LIVING|ASSOCIATION|FOUNDATION|LLC|LTD|INC|CO|COMPANY|CORP|II$|III$|JR|SR)\b/.test(text.replace(/ (II|III|IV)$/,''))) return
  const title = s => s && s[0] + s.slice(1).toLowerCase()
  return ['person', {last_name:title(m[1]), first_name:title(m[2]), middle_name:title(m[3]) || null,
    suffix_name:m[4] || null, prefix_name:null, birth_date:null, us_citizenship_status:null, veteran_status:null}]
}
function lot(acres, sqft) {
  return {lot_type:acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_size_acre:acres, lot_area_sqft:sqft, lot_length_feet:null, lot_width_feet:null, landscaping_features:null,
    view:null, fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
    driveway_condition:null, lot_condition_issues:null}
}
const emptyStructure = {
  architectural_style_type:null,
  attachment_type:null,
  exterior_wall_material_primary:null,
  exterior_wall_material_secondary:null,
  exterior_wall_condition:null,
  exterior_wall_insulation_type:null,
  flooring_material_primary:null,
  flooring_material_secondary:null,
  subfloor_material:null,
  flooring_condition:null,
  interior_wall_structure_material:null,
  interior_wall_surface_material_primary:null,
  interior_wall_surface_material_secondary:null,
  interior_wall_finish_primary:null,
  interior_wall_finish_secondary:null,
  interior_wall_condition:null,
  roof_covering_material:null,
  roof_underlayment_type:null,
  roof_structure_material:null,
  roof_design_type:null,
  roof_condition:null,
  roof_age_years:null,
  gutters_material:null,
  gutters_condition:null,
  roof_material_type:null,
  foundation_type:null,
  foundation_material:null,
  foundation_waterproofing:null,
  foundation_condition:null,
  ceiling_structure_material:null,
  ceiling_surface_material:null,
  ceiling_insulation_type:null,
  ceiling_height_average:null,
  ceiling_condition:null,
  exterior_door_material:null,
  interior_door_material:null,
  window_frame_material:null,
  window_glazing_type:null,
  window_operation_type:null,
  window_screen_material:null,
  primary_framing_material:null,
  secondary_framing_material:null,
  structural_damage_indicators:null
}
const emptyLayout = {
  space_type:null,
  flooring_material_type:null,
  size_square_feet:null,
  has_windows:null,
  window_design_type:null,
  window_material_type:null,
  window_treatment_type:null,
  furnished:null,
  paint_condition:null,
  flooring_wear:null,
  clutter_level:null,
  visible_damage:null,
  countertop_material:null,
  cabinet_style:null,
  fixture_finish_quality:null,
  design_style:null,
  natural_light_quality:null,
  decor_elements:null,
  pool_type:null,
  pool_equipment:null,
  spa_type:null,
  safety_features:null,
  view_type:null,
  lighting_features:null,
  condition_issues:null,
  pool_condition:null,
  pool_surface_type:null,
  pool_water_quality:null
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const [capture] = input.captures.captures
  const request = capture?.request
  const data = JSON.parse(await readCapture('parcel'))
  const pin = data.features?.[0]?.attributes?.parcelid
  const {row, site, polygon} = parcel(data, pin)
  const q = request?.multiValueQueryString
  if (input.captures.captures.length !== 1 || capture.name !== 'parcel' || request.url !== url ||
      request.method !== 'GET' || Object.keys(q).length !== 5 ||
      Object.entries(query(pin)).some(([k,v]) => JSON.stringify(q[k]) !== JSON.stringify(v)))
    throw invalidSourceRecord;
  const {link, emit, source} = writer(input, writeJson, writeRelationship)
  await source('parcel', 'parcel', request, 'County of Summit GIS parcel ' + pin,
    input.captures.sourceUrl.replaceAll('*','%2A'))
  async function child(type, data, relation = type) {
    await emit(type, type, data, 'parcel')
    await link('property_has_' + relation, 'property', type)
  }
  const single = row.usecd === '510' && row.classcd === 'R'
  if (row.resflrarea != null && (!Number.isInteger(row.resflrarea) || row.resflrarea < 0))
    throw invalidSourceRecord;
  await emit('property', 'property', {parcel_identifier:pin, property_type:single ? 'SingleFamily' : 'LandParcel',
    number_of_units:single ? 1 : undefined, number_of_units_type:single ? 'One' : undefined,
    property_usage_type:({R:'Residential',C:'Commercial',I:'Industrial',A:'Agricultural'})[row.classcd],
    property_legal_description_text:clean(row.prprtydscrp) || null, property_structure_built_year:yearOf(row.resyrblt),
    livable_floor_area:row.resflrarea ? String(row.resflrarea) : undefined}, 'parcel')
  await child('normalized_address', site, 'address')
  await child('parcel', {parcel_identifier:pin})
  await child('location', {township:null, range:null, section:null, block:null})
  await link('property_has_file','property','file_parcel')
  await emit('geometry','geometry',{polygon},'parcel')
  await link('parcel_has_geometry','parcel','geometry')
  const area = /^([\d.]+) a$/i.exec(clean(row.statedarea))
  if (area && amount(area[1]) > 0) await child('lot',lot(amount(area[1]),null))
  const style = {RANCH:'Ranch', COLONIAL:'Colonial', TUDOR:'Tudor'}[row.resstrtypval]
  if (style || row.floorcount > 0) {
    if (row.floorcount && !(row.floorcount > 0 && Number.isFinite(row.floorcount))) throw invalidSourceRecord;
    await child('structure',{...emptyStructure, number_of_stories:row.floorcount || null,
      architectural_style_type:style || null})
  }
  if (row.resflrarea > 0) await child('layout',{...emptyLayout, space_type:'Living Area',
    space_type_index:'1', is_finished:true, is_exterior:false, size_square_feet:row.resflrarea,
    livable_area_sq_ft:row.resflrarea, built_year:yearOf(row.resyrblt)})
  const owner = !clean(row.ownernme2) && party(clean(row.ownernme1))
  if (owner) {
    await emit(owner[0],owner[0],owner[1],'parcel')
    await link(owner[0] + '_has_property',owner[0],'property')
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
