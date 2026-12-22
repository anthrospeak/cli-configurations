const endpoint = 'https://services6.arcgis.com/j94FvPaik4etwHFk/arcgis/rest/services/NuecesCADWebService/FeatureServer/0/query'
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
      !data.features.length || !Number.isSafeInteger(a?.prop_id) ||
      String(a.prop_id) !== id || a.prop_id_text !== id ||
      text(a.county) !== 'GNU')
    throw invalidSourceRecord;
  // Map polygons can repeat the entire appraisal row under distinct
  // object IDs. Never choose one of multiple sites or sum repeated amounts.
  if (data.features.length > 1) {
    const ids = new Set()
    const fields = Object.keys(a).filter(k => !['ObjectID_1', 'Shape__Area', 'Shape__Length'].includes(k))
    for (const { attributes: row } of data.features) {
      if (!Number.isSafeInteger(row?.ObjectID_1) || ids.has(row.ObjectID_1) ||
          Object.keys(row).length !== Object.keys(a).length || fields.some(k => a[k] !== row[k]))
        throw invalidSourceRecord;
      ids.add(row.ObjectID_1)
    }
  }
  return a
}

// Nueces CAD addr_* and zip columns belong to the owner. Use only situs_* here.
// A subdivision unit preceding a block and lot identifies the plat.
// A condo's unit must appear independently in its situs.
function unitEvidence(legal, unit) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const description = condo ? legal : legal.replace(/\bUNIT [A-Z0-9-]+ (?=(?:BLK|BLOCK|BK) [A-Z0-9-]+ (?:LOT|LT) )/, '')
  const tags = [...description.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !unit) || tags.some(m => m[1] !== unit || /^(?:BLDG|BUILDING) /.test(m[0])))
    throw invalidSourceRecord;
}


function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  let tail = upper(a.situs_street_sufix)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const bare = /^([A-Z]+) ([A-Z0-9-]+)$/.exec(tail)
  if (bare && /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && /\bUNIT #?([A-Z0-9-]+)/.exec(legal)?.[1] === bare[2])
    tail = bare[1] + ' #' + bare[2]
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
      upper(a.situs_state) !== 'TX' || !/^[A-Z][A-Z '-]*$/.test(city) ||
      (!zip || !/^78\d{3}$/.test(zip[1])) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && (!type.test(suffix) || suffix.includes(' '))))
    throw invalidSourceRecord;
  unitEvidence(legal, unit?.[1])
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Nueces', city_name: city || null,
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
  if (property.property_type === 'Unit') property.ownership_estate_type = 'Condominium'
  if (/\bLIFE ESTATE\b/i.test(legal)) property.ownership_estate_type = 'LifeEstate'
  if (/\bSERIAL\b.+\bLABEL\b.+\bMAKE\b/i.test(legal)) {
    property.property_type = 'ManufacturedHome'
    property.structure_form = 'ManufacturedHousing'
  }
  // Keep plat section and phase in the subdivision, not in PLSS section.
  const subdivision = legal.split(/,? (?:BLOCK|BLK|LOT|LT|BK|SERIAL|UNIT) /i)[0]
  if ((subdivision !== legal || /\b(?:ADDITION|ADDN|SUBDIVISION)$/i.test(legal)) &&
      !/^(?:A\d+|ACRES?|PT OF)\b/i.test(subdivision))
    property.subdivision = subdivision.replace(/ \d+-\d+$/, '')
  function component(column, pattern) {
    const value = text(column)
    const label = pattern.exec(legal)?.[1]
    if (value && label && upper(value) !== upper(label)) throw Error('Conflicting legal components')
    return value || label
  }
  const block = component(a.block, /\b(?:BLOCK|BLK|BK) ([A-Z0-9-]+)(?=,| LOT | LT | GEO#|$)/i)
  const lot = component(/\b(?:LOT|LT) /i.test(legal) ? a.tract_or_lot : null,
    /\b(?:LOT|LT) ((?:PT OF )?[A-Z0-9-]+(?:\s*[-,&]\s*(?:PT OF )?[A-Z0-9-]+)*?)(?=, | BLK | BLOCK | BK | GEO#|$)/i)
  const coords = data.features.length === 1 ? feature.centroid : null
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -98.1 && x < -96.8 && y > 27.45 && y < 28.0
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      data.features.some(f => f.centroid && !validPoint(f.centroid.x, f.centroid.y))) throw invalidSourceRecord;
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
  await emit('file', { name: 'Nueces CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)))
    throw Error('Invalid Nueces appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.imprv_val ?? null,
      property_land_amount: a.land_val ?? undefined, property_market_value_amount: a.market ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }
  else throw Error('Missing Nueces appraisal year or values')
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
