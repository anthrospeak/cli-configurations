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
  await link('tax_has_file','tax','file')
  if (school && !placeholder.test(school)) {
    await emit('tax_authority', {authority_name:school, authority_category:'School District',
      authority_account_identifier:null})
    await link('tax_has_authority','tax','tax_authority')
    await link('property_has_tax_authority','property','tax_authority')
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
