const endpoint = 'https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/HaysCADWebService1/FeatureServer/0/query'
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
      String(a.prop_id) !== id || a.prop_id_text !== id ||
      (/^R\d+$/.test(text(a.map_id)) && a.map_id !== 'R' + id) ||
      (text(a.county) && !/^(HAYS|HAYS COUNTY|48209)$/i.test(text(a.county))))
    throw invalidSourceRecord;
  return a
}

// Hays CAD addr_* and zip columns belong to the owner. Use only situs_* here.
// The suffix column can include a unit (e.g. ST #9). Never drop it.
function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  const tail = upper(a.situs_street_sufix)
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const raw = upper(a.situs_street)
  const tag = /(?:^| )(?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const unit = tag.exec(tail) || tag.exec(raw)
  if (tag.test(tail) && tag.test(raw)) throw Error('Ambiguous situs unit')
  let street = raw.replace(tag, '')
  let suffix = tail.replace(tag, '')
  const type = /(?:^| )(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|FWY|PASS|TRCE|BLF|BND|VW|RUN|XING|PATH|WALK|SQ|PT|VLY|CRK)$/
  const embedded = type.exec(street)
  if (embedded && embedded.index > 0) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street types')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:CR|COUNTY ROAD|RR|RM|FM|SH|STATE HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:N A|NA|UNDISCLOSED|NONE|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|NOT VALID|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (/\b(?:ST|RD|DR|LN|AVE|TRL|CT|BLVD|WAY|CIR|CV) \d/.test(street) ||
      !/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|BUILDING|LOT|TRLR|APARTMENT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (text(a.situs_zip) && (!zip || !/^78\d{3}$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && (!type.test(suffix) || suffix.includes(' '))))
    throw invalidSourceRecord;
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:BLDG|BUILDING|APT|SUITE|UNIT)\s+#?([A-Z0-9-]+)/g)]
  // A situs such as #B7 can encode both building B and unit 7.
  const building = tags.find(m => /^(?:BLDG|BUILDING) /.test(m[0]))
  const apartment = tags.find(m => /^(?:UNIT|APT|SUITE) /.test(m[0]))
  const composite = tags.length === 2 && building && apartment &&
    unit?.[1] === building[1] + apartment[1]
  if ((condo && !unit) || (!composite && (building || tags.some(m => m[1] !== unit?.[1]))))
    throw invalidSourceRecord;
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Hays', city_name: city || null,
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
  if (/\bSERIAL\b.+\bLABEL\b.+\bMAKE\b/i.test(legal)) {
    property.property_type = 'ManufacturedHome'
    property.structure_form = 'ManufacturedHousing'
  }
  // Keep plat section and phase in the subdivision, not in PLSS section.
  const subdivision = legal.split(/,? (?:BLOCK|BLK|LOT|SERIAL|UNIT) /i)[0]
  if ((subdivision !== legal || /\b(?:ADDITION|ADDN|SUBDIVISION)$/i.test(legal)) &&
      !/^(?:A\d+|ACRES?|PT OF)\b/i.test(subdivision))
    property.subdivision = subdivision.replace(/ \d+-\d+$/, '')
  function component(column, pattern) {
    const value = text(column)
    const label = pattern.exec(legal)?.[1]
    if (value && label && upper(value) !== upper(label)) throw Error('Conflicting legal components')
    return value || label
  }
  const block = component(a.block, /\b(?:BLOCK|BLK) ([A-Z0-9-]+)(?=,| LOT | GEO#|$)/i)
  const lot = component(/\bLOT /i.test(legal) ? a.tract_or_lot : null,
    /\bLOT ((?:PT OF )?[A-Z0-9-]+(?:\s*[-,&]\s*(?:PT OF )?[A-Z0-9-]+)*?)(?=, | BLK | BLOCK | GEO#|$)/i)
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -98.7 && x < -97.6 && y > 29.7 && y < 30.5
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Hays CAD coordinates')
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
  await emit('location', { township: null, range: null, section: null, block: block || null, lot: lot || null,
    latitude: coords?.y, longitude: coords?.x })
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'Hays CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  // Hays reports market independently of its land and improvement columns.
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)))
    throw Error('Invalid Hays appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.imprv_val ?? null,
      property_land_amount: a.land_val ?? undefined, property_market_value_amount: a.market ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }
  else throw Error('Missing Hays appraisal year or values')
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
