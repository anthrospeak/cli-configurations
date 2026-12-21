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
  // Tax roll acreage and mapped polygon area are distinct measurements.
  if (a.TAXACRES > 0 || a.Shape__Area > 0) {
    await emit('lot',{...blankLot,lot_size_acre:a.TAXACRES > 0 ? a.TAXACRES : undefined,
      lot_area_sqft:a.Shape__Area > 0 ? Math.round(a.Shape__Area) : null})
    await link('property_has_lot','property','lot')
  }
  const stories = /^([1-9]\d?(?:\.\d+)?)( 1\/2)?$/.exec(clean(a.STORIES))
  if (stories) {
    await emit('structure',{...blankStructure,number_of_stories:Number(stories[1])+(stories[2] ? 0.5 : 0)})
    await link('property_has_structure','property','structure')
  }
  const utilities = clean(a.UTILITIES)
  const utility = {...blankUtility}
  if (/\bWELL\b/.test(utilities)) utility.water_source_type = 'Well'
  if (/\bSEPTIC\b/.test(utilities)) utility.sewer_type = 'Septic'
  if (/\bELECTRIC\b/.test(utilities)) utility.public_utility_type = 'ElectricityAvailable'
  if (utility.water_source_type || utility.sewer_type || utility.public_utility_type) {
    await emit('utility',utility)
    await link('property_has_utility','property','utility')
  }

  // Keep a single identity for repeated parties. Do not expand shared surnames,
  // trusts or ambiguous organizations into individual ownership claims.
  const parties = new Map()
  async function party(raw) {
    const text = clean(raw)
    if (!text || bad.test(text) || /\b(?:TRUSTEES?|TRS?|TRUST|ESTATE|ET AL|ET UX|ET VIR|DEED|SURV)\b/.test(text)) return
    if (parties.has(text)) return parties.get(text)
    let type, person
    if (/^[A-Z0-9 &'.-]+ (?:LLC|INC|CORP|LTD|LLP)\.?(?: OF [A-Z ]+)?$/.test(text)) {
      type = 'company'
      person = {name:raw.trim(),sunbiz_document_number:null}
    } else {
      const m = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?$/.exec(text)
      if (!m || /\b(?:UNIVERSITY|COLLEGE|ENTERPRISES|LAND|FARMS?|REALTY|CHURCH|TEMPLE|HOLDINGS|SCHOOL|CORP|INC|LLC|LTD|BANK|COMPANY|STATE|CITY|COUNTY|BOARD|JR|SR|II|III|IV|THE|OF|AND|CO)\b/.test(text)) return
      const title = s => s ? s[0]+s.slice(1).toLowerCase() : null
      type = 'person'
      person = {last_name:title(m[1]),first_name:title(m[2]),middle_name:title(m[3]),prefix_name:null,
        suffix_name:null,birth_date:null,us_citizenship_status:null,veteran_status:null}
    }
    const key = type+'_'+(parties.size+1)
    await emit(type,person,key)
    const result = {type,key}
    parties.set(text,result)
    return result
  }
  const owner = await party(a.OWNERNAME)
  if (owner) {
    await link(owner.type+'_has_property',owner.key,'property')
    if (a.MAILST === 'OH' && !a.MAILATTN && !a.MAILCAREOF) {
      let mail
      try {
        const zip = clean(a.MAILZIP) + (a.MAILZIP4 ? '-'+clean(a.MAILZIP4) : '')
        mail = site(clean(a.MAILADDR),clean(a.MAILCITY),zip)
      } catch { /* Nonstandard mailing addresses remain in the capture. */ }
      if (mail) {
        delete mail.county_name
        await emit('normalized_address',mail,'normalized_address_mail')
        await link(owner.type+'_has_mailing_address',owner.key,'normalized_address_mail')
      }
    }
  }
  for (const {prefix,day,price} of rows) {
    const key = 'sales_history_'+prefix.toLowerCase()
    await emit('sales_history',{ownership_transfer_date:day,purchase_price_amount:price},key)
    await link('property_has_sales_history','property',key)
    const instrument = clean(a[prefix+'DEEDLINK']) || (prefix === 'T1' ? clean(a.INSTRUMENT) : '')
    const deed = {}
    if (/^(?!0+$|9+$)\d+(?:-\d+)?$/.test(instrument)) deed.instrument_number = instrument
    const kind = clean(a[prefix+'DEEDTYPE'])
    if (kind === 'SH - SHERIFF') deed.deed_type = "Sheriff's Deed"
    if (kind === 'WD - WARRANTY') deed.deed_type = 'Warranty Deed'
    if (kind === 'QC - QUIT CLAIM') deed.deed_type = 'Quitclaim Deed'
    if (Object.keys(deed).length) {
      const document = 'deed_'+prefix.toLowerCase()
      await emit('deed',deed,document)
      await link('sales_history_has_deed',key,document)
      await link('deed_has_file',document,'file')
    }
    for (const raw of new Set([clean(a[prefix+'FROM']),clean(a[prefix+'TO'])])) {
      const p = await party(raw)
      if (p) await link('sales_history_has_'+p.type,key,p.key)
    }
  }
}

const blankLot = {
  lot_type:null, lot_length_feet:null, lot_width_feet:null, lot_area_sqft:null,
  landscaping_features:null, view:null, fencing_type:null, fence_height:null, fence_length:null,
  driveway_material:null, driveway_condition:null, lot_condition_issues:null
}

const blankStructure = {
  architectural_style_type:null, attachment_type:null, exterior_wall_material_primary:null,
  exterior_wall_material_secondary:null, exterior_wall_condition:null,
  exterior_wall_insulation_type:null, flooring_material_primary:null,
  flooring_material_secondary:null, subfloor_material:null, flooring_condition:null,
  interior_wall_structure_material:null, interior_wall_surface_material_primary:null,
  interior_wall_surface_material_secondary:null, interior_wall_finish_primary:null,
  interior_wall_finish_secondary:null, interior_wall_condition:null, roof_covering_material:null,
  roof_underlayment_type:null, roof_structure_material:null, roof_design_type:null,
  roof_condition:null, roof_age_years:null, gutters_material:null, gutters_condition:null,
  roof_material_type:null, foundation_type:null, foundation_material:null,
  foundation_waterproofing:null, foundation_condition:null, ceiling_structure_material:null,
  ceiling_surface_material:null, ceiling_insulation_type:null, ceiling_height_average:null,
  ceiling_condition:null, exterior_door_material:null, interior_door_material:null,
  window_frame_material:null, window_glazing_type:null, window_operation_type:null,
  window_screen_material:null, primary_framing_material:null, secondary_framing_material:null,
  structural_damage_indicators:null
}

const blankUtility = {
  cooling_system_type:null, heating_system_type:null, public_utility_type:null, sewer_type:null,
  water_source_type:null, plumbing_system_type:null, plumbing_system_type_other_description:null,
  electrical_panel_capacity:null, electrical_wiring_type:null, hvac_condensing_unit_present:null,
  electrical_wiring_type_other_description:null, solar_panel_type:null,
  solar_panel_type_other_description:null, smart_home_features:null,
  smart_home_features_other_description:null, hvac_unit_condition:null, hvac_unit_issues:null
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
