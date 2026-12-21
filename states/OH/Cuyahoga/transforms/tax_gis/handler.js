const layer = 'https://gis.cuyahogacounty.gov/server/rest/services/CCFO/Parcel_Fabric_Taxparcels/FeatureServer/0/query'
const where = id => "parcel_id='" + id + "'"
const validId = id => typeof id === 'string' && /^\d{8}[A-Z0-9]?$/.test(id) && !/^0+$/.test(id)

function parcel(data, id) {
  if (!validId(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (a?.parcel_id !== id || (a.parcelpin && a.parcelpin !== id))
    throw invalidSourceRecord;
  const number = clean(a.parcel_addr), street = clean(a.parcel_street), unit = clean(a.parcel_unit)
  const city = clean(a.parcel_city), zip = clean(a.parcel_zip)
  const main = [number, clean(a.parcel_predir), street, clean(a.parcel_suffix)].filter(Boolean).join(' ')
  const address = site(main + (unit ? ' #' + unit : ''), city, zip)
  const full = clean(a.par_addr_all).replace(/\s*,\s*/g,' ').replace(/ (?:UNIT |APT |STE |# ?)/,' #')
  if (address.street_number !== number || address.street_name !== street ||
      address.street_pre_directional_text !== (clean(a.parcel_predir) || null) ||
      (full && full !== [main, unit && '#' + unit, city, 'OH', zip].filter(Boolean).join(' ')))
    throw invalidSourceRecord;
  return {a, address}
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city, zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[3]) || placeholder.test(line) || !/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city) ||
      (zip && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Missing or invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Cuyahoga', state_code: 'OH', country_code: 'US'
  }
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const request = input.captures.captures.find(c => c.name === 'source')?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.parcel_id
  const {a, address} = parcel(data, id)
  const query = request?.multiValueQueryString
  if (request?.url !== layer || request.method !== 'GET' || query?.where?.length !== 1 ||
      query.where[0] !== where(id) || query.outFields?.[0] !== '*')
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const single = a.res_bldg_count === 1 && a.com_bldg_count === 0
  const built = single && Number.isInteger(a.min_age) && a.min_age === a.max_age &&
    a.min_age >= 1700 && a.min_age <= a.parcel_year ? a.min_age : undefined
  const family = /^([1-4])-FAMILY\b/.exec(clean(a.tax_luc_description))
  const units = single && family ? Number(family[1]) :
    a.res_bldg_count === 0 && a.com_living_units > 0 ? a.com_living_units : undefined
  await emit('property', {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: a.legal_description?.trim() || null,
    zoning: a.zoning_code?.trim() || undefined,
    property_usage_type: ({RESIDENTIAL:'Residential', COMMERCIAL:'Commercial',
      INDUSTRIAL:'Industrial', AGRICULTURAL:'Agricultural'})[clean(a.prop_class_desc)],
    number_of_units: units, property_structure_built_year: built,
    livable_floor_area: a.total_res_liv_area >= 10 ? String(a.total_res_liv_area) : undefined,
    build_status: built ? 'Improved' : undefined
  })
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  const center = data.features[0].centroid
  if (data.spatialReference?.wkid !== 4326 || !Number.isFinite(center?.x) || !Number.isFinite(center?.y) ||
      center.x <= -82.1 || center.x >= -81.3 || center.y <= 41.2 || center.y >= 41.8)
    throw Error('Invalid parcel centroid')
  await emit('location', {longitude: center.x, latitude: center.y,
    township: null, range: null, section: null, block: null})
  await link('property_has_location', 'property', 'location')
  await emit('file', {name: 'Cuyahoga parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A')})
  await link('property_has_file', 'property', 'file')

  const taxes = []
  async function assessment(year, values, name) {
    const fields = Object.entries(values).filter(([,v]) => v != null)
    if (!fields.length || year == null) return
    if (!Number.isInteger(year) || year < 1800 || year > a.parcel_year ||
        fields.some(([,v]) => !Number.isFinite(v) || v < 0))
      throw invalidSourceRecord;
    await emit('tax', {
      tax_year: year, property_building_amount: null, monthly_tax_amount: null,
      period_start_date: null, period_end_date: null, ...Object.fromEntries(fields)
    }, name)
    await link('property_has_tax', 'property', name)
    taxes.push(name)
  }
  if (a.prev_tax_year != null && a.cur_tax_year != null && a.prev_tax_year >= a.cur_tax_year)
    throw Error('Conflicting assessment years')
  if (a.tax_assessed_land != null && a.tax_assessed_improvement != null &&
      a.tax_assessed_total != null && Math.abs(a.tax_assessed_land + a.tax_assessed_improvement - a.tax_assessed_total) > 0.01)
    throw Error('Conflicting assessment amounts')
  await assessment(a.cur_tax_year, {
    property_land_amount: a.certified_tax_land, property_building_amount: a.certified_tax_building,
    property_market_value_amount: a.tax_market_total, property_assessed_value_amount: a.tax_assessed_total,
    property_exemption_amount: a.certified_exempt_total, yearly_tax_amount: a.net_tax_total,
    millage_rate: a.effective_rate
  }, 'tax')
  await assessment(a.prev_tax_year, {
    property_market_value_amount: a.prev_market_total, property_assessed_value_amount: a.prev_assessed_total,
    yearly_tax_amount: a.prev_net_tax_total
  }, 'tax_previous')

  if (!taxes.length) throw invalidSourceRecord;
  for (const key of taxes) await link('tax_has_file', key, 'file')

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
