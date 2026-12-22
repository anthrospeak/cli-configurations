const endpoint = 'https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/BrazoriaCADWebService/FeatureServer/0/query'
const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function query(id) {
  return {
    where: ['prop_id=' + id], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.prop_id) ||
      String(a.prop_id) !== id || a.prop_id_text !== id || text(a.county) !== 'GBC')
    throw invalidSourceRecord;
  return a
}

// Brazoria's addr_* and zip columns belong to the owner. Use only situs_* here.
// The suffix column can include a unit (e.g. ST #9). Never drop it.
function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  const tail = upper(a.situs_street_sufix)
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const raw = upper(a.situs_street)
  const tag = /(?:^| )(?:#\s*|(?:APT|UNIT|STE|SUITE|BLDG) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const unit = tag.exec(tail) || tag.exec(raw)
  if (tag.test(tail) && tag.test(raw)) throw Error('Ambiguous situs unit')
  let street = raw.replace(tag, '')
  let suffix = tail.replace(tag, '')
  const type = /(?:^| )(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|FWY)$/
  const embedded = type.exec(street)
  if (embedded && embedded.index > 0) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street types')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:CR|COUNTY ROAD|FM|SH|STATE HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:N A|NA|UNDISCLOSED|NONE|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && (!type.test(suffix) || suffix.includes(' '))))
    throw invalidSourceRecord;
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:BLDG|BUILDING|APT|SUITE|UNIT)\s+#?([A-Z0-9-]+)/g)]
  if ((condo && !unit) || tags.some(m => (condo || /\d/.test(m[1])) && m[1] !== unit?.[1]))
    throw invalidSourceRecord;
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Brazoria', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit?.[1] || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const id = feature?.attributes?.prop_id_text
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const address = situs(a)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(text).filter(Boolean).join(' ')
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (/\bLIFE ESTATE\b/i.test(legal)) property.ownership_estate_type = 'LifeEstate'
  if (address.unit_identifier && /\b(?:BLDG|BUILDING)\s+#?\d+\b.*\bCOMMON ELEMENTS\b/i.test(legal))
    property.property_type = 'Building'
  if (/^S\d/.test(a.abs_subdv_cd) && /\b(?:BLK|BLOCK|LOT) /.test(legal)) {
    const subdivision = legal.split(/ \(| (?:BLOCK|BLK|LOT) /)[0]
    if (subdivision && subdivision !== legal) property.subdivision = subdivision
  }
  const block = text(a.block)
  const lot = /\bLOT /.test(legal) ? text(a.tract_or_lot).split(' (')[0] : ''
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -96 && x < -95 && y > 28.7 && y < 29.7
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Brazoria CAD coordinates')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  if (coords || block || lot) {
    await emit('location', { township: null, range: null, section: null, block: block || null, lot: lot || null,
      latitude: coords?.y, longitude: coords?.x })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', { name: 'Brazoria CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)) ||
      (values.every(v => v != null) && Math.abs(a.market - a.land_val - a.imprv_val) > 0.01))
    throw Error('Invalid or inconsistent Brazoria appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.imprv_val ?? null,
      property_land_amount: a.land_val ?? undefined, property_market_value_amount: a.market ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }
  else throw Error('Missing Brazoria appraisal year or values')
  await link('tax_has_file', 'tax', 'file')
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
