const valid = id => typeof id === 'string' && /^(?!0{10}|9{10})\d{10}$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city))) ||
      (zip !== null && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Fairfield', state_code: 'OH', country_code: 'US'
  }
}

// Fairfield County Auditor, GIS Department. One latest sale, no parcel count
// or allocation field. PRICE is retained only in the original response.
const layer = 'https://gis.co.fairfield.oh.us/arcgis/rest/services/OpenData/ParcelBoundaries/MapServer/0/query'
const query = id => ({where:["PIN='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json']})

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const {attributes:a, geometry} = data.features[0]
  if (a.PIN !== id || a.PARID !== id) throw invalidSourceRecord;
  const address = site(clean(a.PADDR1))
  if (!Number.isInteger(a.ADRNO) || address.street_number !== String(a.ADRNO) ||
      address.street_name !== clean(a.ADRSTR) || address.street_suffix_type.toUpperCase() !== clean(a.ADRSUF) ||
      address.street_pre_directional_text !== (clean(a.ADRDIR) || null) ||
      address.street_post_directional_text !== (clean(a.ADRSUF2) || null))
    throw invalidSourceRecord;
  let day
  if (a.SALEDT != null) {
    if (!Number.isSafeInteger(a.SALEDT) || a.SALEDT % 86400000 !== 0 ||
        a.SALEDT < Date.UTC(1800,0,1) || a.SALEDT > Date.now())
      throw invalidSourceRecord;
    day = new Date(a.SALEDT).toISOString().slice(0,10)
    if (['1899-12-30','1900-01-01','1970-01-01'].includes(day) ||
        a.SALEYEAR !== Number(day.slice(0,4))) throw Error('Conflicting sale year or sentinel')
  }
  return {a, address, day, geometry}
}
const inCounty = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -82.9 && x < -82.3 && y > 39.5 && y < 40.05

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PIN
  const {a, address, day, geometry} = parcel(data, id)
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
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
  await emit('file', {name:'Fairfield County Auditor GIS parcel ' + id, original_url})
  const description = [a.LEGAL1,a.LEGAL2,a.LEGAL3].map(v => v?.trim()).filter(Boolean).join(' ')
  const survey = /^R (\d+) T (\d+) S (\d+)\b/.exec(description)
  const plat = /^([A-Z][A-Z0-9 '-]+ (?:SEC \d+|ADD(?:ITION)?(?: NO \d+)?|DIV NO \d+)) (?:BLOCK ([A-Z0-9]+) )?LOT ([A-Z0-9]+)(?: VAC ALLEY)?$/.exec(description)
  const lot = plat?.[3] || /(?:^| )(?:PT )?LOT ([A-Z0-9]+)$/.exec(description)?.[1]
  await emit('property', {
    property_type:'LandParcel', parcel_identifier:id,
    property_legal_description_text:description || null, subdivision:plat?.[1],
    property_usage_type:({R:'Residential', C:'Commercial', I:'Industrial', A:'Agricultural'})[a.CLASS],
    number_of_units:a.CLASS === 'R' && a.LUC === '510' ? 1 : undefined,
    build_status:a.YRBLT > 0 || a.SFLA > 0 || a.APRBLDG > 0 ? 'Improved' : undefined,
    property_structure_built_year:a.YRBLT >= 1700 && a.YRBLT <= new Date().getUTCFullYear() ? a.YRBLT : undefined,
    livable_floor_area:a.SFLA >= 10 ? String(a.SFLA) : undefined
  })
  await emit('location', {township:survey?.[2] || null, range:survey?.[1] || null,
    section:survey?.[3] || null, block:plat?.[2] || null, lot})
  if (day) {
    await emit('sales_history', {ownership_transfer_date:day})
    await link('property_has_sales_history','property','sales_history')
    const deed = {}
    for (const [key,value] of [['instrument_number',a.INSTRUNO],['book',a.BOOK],['page',a.PAGE]]) {
      if (typeof value === 'string' && /^[A-Z0-9-]+$/.test(value.trim()) && !/^0+$/.test(value.trim()) &&
          !placeholder.test(clean(value))) deed[key] = value.trim()
    }
    if (Object.keys(deed).length) {
      await emit('deed', deed)
      await link('sales_history_has_deed','sales_history','deed')
      await link('deed_has_file','deed','file')
    }
  }
  await link('property_has_file','property','file')
  await link('property_has_address','property','normalized_address')
  await link('property_has_location','property','location')
  await emit('parcel', {parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  // A single polygon entity cannot encode multiple parts or interior holes.
  if (geometry?.rings?.length === 1) {
    const points = geometry.rings[0]
    if (data.spatialReference?.wkid !== 4326 || points.length < 4 ||
        points.some(([x,y]) => !inCounty(x,y)) ||
        points[0][0] !== points.at(-1)[0] || points[0][1] !== points.at(-1)[1])
      throw Error('Invalid parcel boundary')
    await emit('geometry', {polygon:points.map(([longitude,latitude]) => ({longitude,latitude}))})
    await link('parcel_has_geometry','parcel','geometry')
  }
  const acreage = a.ACRES
  const sqft = Math.round(a.Shape_Area)
  if (acreage > 0 || sqft > 0) {
    await emit('lot', {lot_size_acre:acreage > 0 ? acreage : undefined,
      lot_area_sqft:sqft > 0 ? sqft : null, lot_type:null,
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null,
      fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
      driveway_condition:null, lot_condition_issues:null})
    await link('property_has_lot','property','lot')
  }
  if (Number.isFinite(a.STORIES) && a.STORIES > 0) {
    await emit('structure', {...emptyStructure, number_of_stories:a.STORIES})
    await link('property_has_structure','property','structure')
  }
  // LASTNAME corroborates surname order. Do not expand shared surnames or trustees.
  const name = clean(a.OWN1), second = clean(a.OWN2), surname = clean(a.LASTNAME)
  let recipient
  if (!second && /^.+ (?:LLC|INC|CORP|LTD|LLP)\.?$/.test(name) &&
      !/ & | ET AL | TRUSTEE /.test(name) && !placeholder.test(name)) {
    await emit('company', {name:a.OWN1.trim(), sunbiz_document_number:null})
    await link('company_has_property','company','property')
    recipient = 'company'
  } else if (/^[A-Z]{2,}$/.test(surname) && !/\b(?:TRUST|TRUSTEE|TRS|TR|ET AL|ESTATE|LLC|INC|COMPANY|COUNTY|CITY|BOARD|BANK|CHURCH|CORP|LTD|DIVISION)\b/.test(name.slice(surname.length) + ' ' + second)) {
    const title = s => s ? s[0] + s.slice(1).toLowerCase() : null
    const parties = [name, second.replace(/^& /,'').replace(/ SURV$/,'')]
    for (const [i, text] of parties.entries()) {
      const m = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: (JR|SR))?$/.exec(text)
      if (!m || m[1] !== surname || placeholder.test(text) || /^(?:JR|SR|III|II|SURV)$/.test(m[3])) continue
      const key = i === 0 ? 'person' : 'person_second'
      await emit('person', {first_name:title(m[2]), last_name:title(surname), middle_name:title(m[3]),
        suffix_name:m[4] ? title(m[4]) + '.' : null, birth_date:null, prefix_name:null,
        us_citizenship_status:null, veteran_status:null}, key)
      await link('person_has_property',key,'property')
      if (!second) recipient = key
    }
  }
  if (recipient && clean(a.MSTATECODE) === 'OH' && !clean(a.MADDR2) && !clean(a.MADDR3)) {
    let mail
    try {
      mail = site(clean(a.MADDR1), clean(a.MCITYNAME), clean(a.MZIP1))
    } catch {
      // Non-street mailing addresses remain in the capture.
    }
    if (mail) {
      delete mail.county_name
      await emit('normalized_address', mail, 'normalized_address_mail')
      await link(recipient + '_has_mailing_address',recipient,'normalized_address_mail')
    }
  }
}

const emptyStructure = {
  architectural_style_type:null, attachment_type:null, exterior_wall_material_primary:null,
  exterior_wall_material_secondary:null, exterior_wall_condition:null, exterior_wall_insulation_type:null,
  flooring_material_primary:null, flooring_material_secondary:null, subfloor_material:null,
  flooring_condition:null, interior_wall_structure_material:null, interior_wall_surface_material_primary:null,
  interior_wall_surface_material_secondary:null, interior_wall_finish_primary:null, interior_wall_finish_secondary:null,
  interior_wall_condition:null, roof_covering_material:null, roof_underlayment_type:null,
  roof_structure_material:null, roof_design_type:null, roof_condition:null,
  roof_age_years:null, gutters_material:null, gutters_condition:null,
  roof_material_type:null, foundation_type:null, foundation_material:null,
  foundation_waterproofing:null, foundation_condition:null, ceiling_structure_material:null,
  ceiling_surface_material:null, ceiling_insulation_type:null, ceiling_height_average:null,
  ceiling_condition:null, exterior_door_material:null, interior_door_material:null,
  window_frame_material:null, window_glazing_type:null, window_operation_type:null,
  window_screen_material:null, primary_framing_material:null, secondary_framing_material:null,
  structural_damage_indicators:null,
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
