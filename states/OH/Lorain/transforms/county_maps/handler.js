// Lorain County Auditor, Ownership Parcels ISSG. One current parcel per query.
const layer = 'https://maps.lcauditor.com/hosting/rest/services/ParcelFabric/Ownership_Parcels_ISSG/MapServer/1/query'
const valid = id => typeof id === 'string' && /^(?!00|99)\d{2}-\d{2}-\d{3}-\d{3}-\d{3}$/.test(id)
const query = id => ({
  where:["Parcel_Number='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json']
})
const clean = v => typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g,' ') : ''
const placeholder = /\b(?:UNASSIGNED|NOT NUMBERED|NOT PROVIDED|NOT KNOWN|NO NUMBER|NO HOUSE NUMBER|UNDEVELOPED|UNNAMED|UNK|UNKNOWN|NONE|NULL|UNDEFINED|UNAVAILABLE|UNDETERMINED|NONAME|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|ADDRESS|SITUS|VACANT|MULTIPLE|VARIOUS|TEST|TBD|TBA|PENDING|INVALID|PLACEHOLDER|UNNUMBERED|N\/?A|PO BOX|P O BOX|MISSING|REDACTED|WITHHELD|UNSPECIFIED|REAR LAND|NOT ON FILE)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing Rte Lk'.split(' ')

function situs(a) {
  const line = clean(a.Location_Address)
  const locality = clean(a.Location_City_State_Zip)
  const place = /^([A-Z]+(?:[ '-][A-Z]+)*),? OH (44\d{3})(?:-(\d{4}))?$/.exec(locality)
  if (!place || place[1] === 'OH' || placeholder.test(locality) || /^44[09]00$/.test(place[2]) ||
      placeholder.test(line) || !line) throw Error('Missing or invalid Lorain property address')
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
  if ((!unit && /\bCONDO/i.test(a.Land_Use_Name)) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1])))
    throw invalidSourceRecord;
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const route = /^(?:ST RT|STATE ROUTE|US RT|US ROUTE) ([1-9]\d*[A-Z]?)$/.exec(words.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix && !route) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) || !words.length ||
      words.some((w,i) => direction.test(w) || !/^[A-Z0-9'-]*[A-Z][A-Z0-9'-]*$/.test(w) ||
        /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT|BOX)$/.test(w) ||
        (i > 0 && suffixes.some(s => s.toUpperCase() === w))))
    throw invalidSourceRecord;
  return {
    street_number:number, street_name:words.join(' '), street_suffix_type:suffix,
    street_pre_directional_text:pre, street_post_directional_text:post,
    route_number:route?.[1] || null, unit_identifier:unit?.[1] || null,
    city_name:place[1], postal_code:place[2], plus_four_postal_code:place[3] || null,
    county_name:'Lorain', state_code:'OH', country_code:'US'
  }
}

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw invalidSourceRecord;
  const a = data.features[0].attributes
  const pin = id.replaceAll('-', '')
  if (a.Parcel_Number !== id || a.PIN !== pin || a.Parcel_Number_U !== pin || a.RetiredByRecord_Last ||
      (a.Auditor_Link && a.Auditor_Link !== 'https://loraincountyauditor.gov/RealEstate/Default/lookup?number=' + id))
    throw invalidSourceRecord;
  return {a, address:situs(a)}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.Parcel_Number
  const {a, address} = parcel(data, id)
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || request.body != null || !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const legal = clean(a.Legal_Description) && !/^(?:NOT ON FILE|NONE|UNKNOWN|N\/A|NULL)$/.test(clean(a.Legal_Description))
    ? a.Legal_Description.trim() : null
  const usage = {RESIDENTIAL:'Residential', AGRICULTURE:'Agricultural', INDUSTRIAL:'Industrial', COMMERCIAL:'Commercial'}
  const single = /^SINGLE FAMILY DWELLING\b/.test(clean(a.Land_Use_Name))
  await emit('property', {
    parcel_identifier:id, property_type:'LandParcel', property_legal_description_text:legal,
    property_usage_type:usage[clean(a.Class)], number_of_units:single ? 1 : undefined,
    build_status:single && a.Appraised_Improvement_100 > 0 ? 'Improved' : undefined
  })
  await emit('normalized_address', address)
  await link('property_has_address','property','normalized_address')
  const lot = /^LOT\s*#?\s*([0-9]+[A-Z]?)\s*$/im.exec(legal || '')
  await emit('location', {township:null, range:null, section:null, block:null,
    lot:lot && (legal.match(/\bLOTS?\b/gi) || []).length === 1 ? lot[1] : null})
  await link('property_has_location','property','location')
  const original_url = layer + '?' + Object.entries(expected)
    .map(([key,[value]]) => key + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('*','%2A'))
    .join('&')
  await emit('file', {name:'Lorain County Auditor GIS parcel ' + id, original_url})
  await link('property_has_file','property','file')
  if (a.Auditor_Link) {
    await emit('file', {name:'Lorain County Auditor record ' + id, original_url:a.Auditor_Link}, 'file_auditor')
    await link('property_has_file','property','file_auditor')
  }

  await emit('parcel', {parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !Array.isArray(rings) || !rings.length)
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4 ||
        ring.some(([x,y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
          x < -82.5 || x > -81.85 || y < 40.95 || y > 41.8) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw invalidSourceRecord;
  }
  // The geometry class cannot encode holes or disconnected rings.
  if (rings.length === 1) {
    await emit('geometry', {polygon:rings[0].map(([longitude,latitude]) => ({longitude,latitude}))})
    await link('parcel_has_geometry','parcel','geometry')
  }
  // Use the reported acreage first. Native Ohio North GIS areas are square
  // feet and can differ from the legal area, so never combine the two.
  const acres = Number.isFinite(a.Acres) && a.Acres > 0 ? a.Acres : null
  const sqft = !acres && Number.isFinite(a.Shape_Area) && a.Shape_Area >= 1 ? Math.round(a.Shape_Area) : null
  if ((acres || sqft) && !/\bCONDO/i.test(a.Land_Use_Name)) {
    const large = acres ? acres > 0.25 : sqft > 10890
    await emit('lot', {
      lot_size_acre:acres, lot_area_sqft:sqft,
      lot_type:large ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null,
      fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
      driveway_condition:null, lot_condition_issues:null
    })
    await link('property_has_lot','property','lot')
  }

  // The listed owner is surname first. Do not assign that surname to
  // another party whose surname is omitted or whose name order is unclear.
  const listed = clean(a.Listed_Name)
  const lead = listed.split(' & ')[0]
  const contact = clean(a.Owner_Contact_Name)
  let owner
  const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?$/.exec(lead)
  if (listed && !placeholder.test(listed) && (lead === contact || listed === contact)) {
    if (/^.+ (?:LLC|INC|LTD|CORP|LLP)\.?$/.test(listed) && !/ & | ET AL |, .* (?:LLC|INC)/.test(listed)) {
      owner = 'company'
      await emit(owner, {name:a.Listed_Name.trim(), sunbiz_document_number:null})
    } else if (person && !/\b(?:ET AL|TRUST|TRUSTEES?|TR|LLC|CORP|LTD|INC|BANK|ESTATE|JR|SR|II|III|IV|CHURCH|TOWNSHIP|CITY|COUNTY|AUTHORITY|SCHOOL|ASSOCIATION|COMPANY|PROPERTIES|HOLDINGS|GROUP|FARMS|PARTNERS|FOUNDATION)\b/.test(listed)) {
      owner = 'person'
      const title = s => s[0] + s.slice(1).toLowerCase()
      await emit(owner, {
        last_name:title(person[1]), first_name:title(person[2]), middle_name:person[3] ? title(person[3]) : null,
        birth_date:null, prefix_name:null, suffix_name:null, us_citizenship_status:null, veteran_status:null
      })
    }
  }
  if (owner) {
    await link(owner + '_has_property',owner,'property')
    // Contact fields are used exclusively for a distinct owner relationship.
    // No mailing county is printed. Omit it even if the street looks familiar.
    if (a.Owner_Contact_State === 'OH' && /^(?:US|USA)?$/.test(clean(a.Owner_Contact_Country)) &&
        a.Owner_Contact_City && a.Owner_Contact_ZipCode) {
      let mail
      try {
        mail = situs({Location_Address:a.Owner_Contact_Address,
          Location_City_State_Zip:a.Owner_Contact_City + ' OH ' + a.Owner_Contact_ZipCode})
      } catch {
        // Incomplete, PO box and unsupported mailing formats stay in the capture.
      }
      if (mail) {
        delete mail.county_name
        await emit('normalized_address', mail, 'normalized_address_mailing')
        await link(owner + '_has_mailing_address',owner,'normalized_address_mailing')
      }
    }
  }

  // The two sets of values are at 100%. Do not calculate a 35% assessment.
  const year = a.Tax_Year
  if (!Number.isInteger(year) || year < 1901 || year > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  for (const prefix of ['Appraised','Taxable']) {
    const parts = ['Land','Improvement','Total'].map(k => a[prefix + '_' + k + '_100'])
    if (parts.some(n => !Number.isFinite(n) || n < 0) || Math.abs(parts[0]+parts[1]-parts[2]) > 0.005)
      throw Error('Inconsistent ' + prefix + ' roll values')
  }
  if (a.Current_Tax != null && (!Number.isFinite(a.Current_Tax) || a.Current_Tax < 0))
    throw Error('Invalid current tax')
  await emit('tax', {
    tax_year:year, property_land_amount:a.Appraised_Land_100,
    property_building_amount:a.Appraised_Improvement_100,
    property_market_value_amount:a.Appraised_Total_100,
    property_taxable_value_amount:a.Taxable_Total_100,
    agricultural_valuation_amount:a.Has_CAUV === 'YES' ? a.Taxable_Land_100 : undefined,
    yearly_tax_amount:a.Current_Tax ?? null, monthly_tax_amount:null,
    period_start_date:null, period_end_date:null
  })
  await link('property_has_tax','property','tax')
  const school = clean(a.School_District)
  if (school && !placeholder.test(school) && a.District_Name && !clean(a.District_Name).split('/').includes(school))
    throw Error('School district conflict')
  if (school && !placeholder.test(school)) {
    await emit('tax_jurisdiction', {jurisdiction_name:school, jurisdiction_type:'School District'})
    await link('tax_has_tax_jurisdiction','tax','tax_jurisdiction')
  }
  if (clean(a.District_Name) && !placeholder.test(clean(a.District_Name))) {
    await emit('tax_jurisdiction', {jurisdiction_name:a.District_Name, jurisdiction_type:null}, 'tax_jurisdiction_local')
    await link('tax_has_tax_jurisdiction','tax','tax_jurisdiction_local')
  }


  // A blank or placeholder transfer cannot establish a sale.
  if ((a.Date_Conveyed_Query == null && !clean(a.Date_Conveyed)) ||
      (a.Date_Conveyed_Query === Date.UTC(1900,0,1) && clean(a.Date_Conveyed) === '1/1/1900 12:00:00 AM')) return
  // Date Conveyed is the latest transfer, including non-market conveyances.
  // Valid_Sale does not establish single-parcel consideration.
  const stamp = a.Date_Conveyed_Query
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 12:00:00 AM)?$/.exec(clean(a.Date_Conveyed))
  if (!date || !Number.isSafeInteger(stamp) || Date.UTC(+date[3], +date[1]-1, +date[2]) !== stamp ||
      stamp > Date.now() || stamp < Date.UTC(1800,0,1)) throw invalidSourceRecord;
  const day = new Date(stamp).toISOString().slice(0,10)
  if (day !== [date[3],date[1].padStart(2,'0'),date[2].padStart(2,'0')].join('-') ||
      ['1899-12-30','1900-01-01','1970-01-01'].includes(day)) throw invalidSourceRecord;
  await emit('sales_history', {ownership_transfer_date:day})
  await link('property_has_sales_history','property','sales_history')
  const reference = v => typeof v === 'string' && /^[A-Z0-9-]+$/i.test(v.trim()) &&
    /[1-9]/.test(v) ? v.trim() : undefined
  const volume = reference(a.Deed_Volume)
  const page = reference(a.Deed_Page)
  if (volume) {
    await emit('deed', {volume, page})
    await link('sales_history_has_deed','sales_history','deed')
    await link('deed_has_file','deed','file')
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
