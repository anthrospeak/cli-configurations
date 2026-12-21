const url = 'https://scgisa.starkcountyohio.gov/arcgis/rest/services/Auditor/StarkCountyParcels/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^[0-9]{7,8}$/.test(id) && !/^0+$/.test(id)
const query = id => ({
  where: ["PIN='" + id + "'"], outFields: ['*'], returnGeometry: ['false'],
  returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const placeholder = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'.split(' ')
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/

function address(line, locality) {
  const street = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  const city = /^([A-Z][A-Z '-]+?),? OH (4\d{4})(?:[- ](\d{4}))?$/.exec(locality)
  if (!street || !city || placeholder.test(line + ' ' + locality) || /^0+[A-Z]?$/.test(street[3]))
    throw invalidSourceRecord;
  const words = street[2].split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => direction.test(w) || !/[A-Z1-9]/.test(w) ||
    /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(w))) throw invalidSourceRecord;
  return {
    street_number: street[1], street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: street[3] || null,
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    route_number: null, county_name: 'Stark', state_code: 'OH', country_code: 'US'
  }
}

function records(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || data.spatialReference?.wkid !== 4326) throw invalidSourceRecord;
  const seen = new Set()
  for (const {attributes: a, centroid} of data.features) {
    if (a?.PIN !== id || !Number.isSafeInteger(a.OBJECTID) || seen.has(a.OBJECTID))
      throw invalidSourceRecord;
    seen.add(a.OBJECTID)
    if (!Number.isFinite(centroid?.x) || !Number.isFinite(centroid?.y) ||
        centroid.x < -81.8 || centroid.x > -80.9 || centroid.y < 40.5 || centroid.y > 41.1)
      throw Error('Invalid Stark centroid')
  }
  return data.features.map(f => f.attributes)
}

function parse(data, id) {
  const rows = records(data, id)
  if (rows.length !== 1 || rows[0].ROLL_TYPE !== 'RP_OH') throw invalidSourceRecord;
  const a = rows[0]
  const [street, unit, locality, full] = [a.SITE_ADDRESS1, a.SITE_ADDRESS2, a.SITE_ADDRESS3, a.SITE_ADDRESS]
    .map(v => clean(v).toUpperCase())
  const line = [street, unit].filter(Boolean).join(' ')
  if (unit && !/^(?:APT |UNIT |SUITE |STE |# ?)[A-Z0-9-]+$/.test(unit))
    throw invalidSourceRecord;
  if (full !== line + ' ' + locality.replace(',', '').replace(/-(\d{4})$/, ' $1'))
    throw Error('Conflicting property addresses')
  return {a, site: address(line, locality)}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PIN
  const expected = query(id)
  const actual = req?.multiValueQueryString
  if (captures.length !== 1 || captures[0].name !== 'source' || req?.url !== url ||
      req.method !== 'GET' || !actual || Object.keys(actual).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => JSON.stringify(actual[k]) !== JSON.stringify(expected[k])))
    throw invalidSourceRecord;
  const parsed = parse(data, id)
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const property = {parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null}
  const {x, y} = data.features[0].centroid
  const location = {township: null, range: null, section: null, block: null, longitude: x, latitude: y}
  const {a} = parsed
  property.property_legal_description_text = clean(a.LEGAL_DESCRIPTION) || null
  property.subdivision = clean(a.ALLOTMENT) || undefined
  property.property_usage_type = ({RESIDENTIAL:'Residential', COMMERCIAL:'Commercial',
    AGRICULTURAL:'Agricultural', INDUSTRIAL:'Industrial'})[clean(a.CLASSIFICATION)]
  if (a.LAND_USE_CODE === '510' && clean(a.LAND_USE_DESCRIPTION) === 'R - 1-FAMILY DWELLING') {
    if (a.CLASSIFICATION !== 'RESIDENTIAL') throw Error('Conflicting property use')
    property.property_type = 'SingleFamily'
    property.number_of_units = 1
    property.number_of_units_type = 'One'
  }
  if (a.APPRAISED_BUILDING_VALUE > 0) property.build_status = 'Improved'
  if (clean(a.LOT)) location.lot = clean(a.LOT)
  await emit('property', property)
  await emit('normalized_address', parsed.site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {name: 'Stark County Auditor ' + id, original_url: input.captures.sourceUrl.replaceAll('*','%2A')})
  await link('property_has_file', 'property', 'file')
  await emit('parcel', {parcel_identifier: id})
  await link('property_has_parcel', 'property', 'parcel')
  if (a.ACRES != null && (!Number.isFinite(a.ACRES) || a.ACRES < 0)) throw Error('Invalid acres')
  if (a.ACRES > 0) {
    await emit('lot', {
      lot_type: a.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: a.ACRES, lot_length_feet: null, lot_width_feet: null, lot_area_sqft: null,
      landscaping_features: null, view: null, fencing_type: null, fence_height: null, fence_length: null,
      driveway_material: null, driveway_condition: null, lot_condition_issues: null
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // This parcel snapshot does not report parcel count or individual consideration.
  const stamp = a.MOST_RECENT_SALE_DATE
  if (stamp != null) {
    if (!Number.isSafeInteger(stamp) || !Number.isSafeInteger(a.UpdatedDate) || stamp > a.UpdatedDate ||
        stamp > Date.now() || stamp < Date.UTC(1800,0,1)) throw invalidSourceRecord;
    const day = new Date(stamp).toISOString().slice(0,10)
    if (!['04:00:00.000Z','05:00:00.000Z'].includes(new Date(stamp).toISOString().slice(11)) ||
        ['1899-12-30','1900-01-01','1970-01-01'].includes(day)) throw invalidSourceRecord;
    await emit('sales_history', {ownership_transfer_date: day})
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  const year = a.TAXYR
  if (!Number.isInteger(year) || year < 1800 || year > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  for (const basis of ['APPRAISED','ASSESSED']) {
    const [land, building, total] = ['LAND','BUILDING','TOTAL'].map(k => a[basis + '_' + k + '_VALUE'])
    if (![land, building, total].every(v => Number.isFinite(v) && v >= 0) ||
        Math.abs(land + building - total) > 0.01) throw Error('Incomplete or conflicting ' + basis + ' values')
  }
  if (a.EFFECTIVE_TAX_RATE != null && (!Number.isFinite(a.EFFECTIVE_TAX_RATE) || a.EFFECTIVE_TAX_RATE < 0))
    throw Error('Invalid effective rate')
  await emit('tax', {
    tax_year: year, property_land_amount: a.APPRAISED_LAND_VALUE,
    property_building_amount: a.APPRAISED_BUILDING_VALUE, property_market_value_amount: a.APPRAISED_TOTAL_VALUE,
    property_assessed_value_amount: a.ASSESSED_TOTAL_VALUE, millage_rate: a.EFFECTIVE_TAX_RATE,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null
  })
  await link('property_has_tax', 'property', 'tax')
  if (clean(a.TAX_DISTRICT_NAME)) {
    await emit('tax_jurisdiction', {jurisdiction_name: clean(a.TAX_DISTRICT_NAME), jurisdiction_type: null})
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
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
