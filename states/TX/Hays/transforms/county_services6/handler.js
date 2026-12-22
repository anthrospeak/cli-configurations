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

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = feature.geometry?.rings
  // A single polygon cannot describe holes or disjoint rings.
  if (rings?.length === 1) {
    const ring = rings[0]
    if (!Array.isArray(ring) || ring.length < 4 || ring.some(([x, y]) => !validPoint(x, y)) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw invalidSourceRecord;
    await emit('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // Shape__Area is in square feet on this layer (WKID 2278). Prefer
  // legal acreage where supplied. Do not add digits to the legal measure.
  const area = a.Shape__Area
  const mappedAcres = data.geometryProperties?.units === 'esriFeet' && Number.isFinite(area) && area > 0
    ? area / 43560 : null
  // A mapped building footprint or common interest is not a lot area.
  const acres = property.property_type === 'LandParcel' ? a.legal_acreage ?? (lot ? mappedAcres : null) : null
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }

  // File-as is the current owner, not necessarily a party named in the deed.
  const owner = text(a.file_as_name)
  const person = /^([A-Z][A-Z'-]+), ([A-Z][A-Z'-]+)(?: ([A-Z]+))?$/.exec(owner)
  const title = v => v ? v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase()) : null
  let party
  if (/^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD|CO)\.?$/i.test(owner) && !/\b(?:ET AL|ETUX|TRUST|AND)\b/.test(owner)) {
    party = 'company'
    await emit(party, { name: owner, sunbiz_document_number: null })
  } else if (person && !/\b(?:ESTATE|TRUST|ETUX|ETAL|HEIRS|AND|REALTY|ASSOCIATES|BANK|COMPANY|LTD|LP|CORP|HOLDINGS|UNIVERSITY|SCHOOL|DISTRICT|COUNTY|CITY|JR|SR|III|II|LLC|INC|UNKNOWN|REDACTED|CONFIDENTIAL)\b/.test(owner)) {
    party = 'person'
    await emit(party, { last_name: title(person[1]), first_name: title(person[2]), middle_name: title(person[3]),
      prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null })
  }
  if (party) {
    await link(party + '_has_property', party, 'property')
    const lines = [a.addr_line1, a.addr_line2, a.addr_line3].map(upper).filter(Boolean)
    if (lines.length === 2 && /^(?:UNIT|STE|APT|SUITE) #?[A-Z0-9-]+$/.test(lines[1]))
      lines.splice(0, 2, lines.join(' '))
    const mail = /^([1-9]\d*) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+) (RD|ST|LN|CT|DR|AVE|BLVD|TRL|PL|WAY|CIR|FWY|LOOP|CV|PKWY)(?: (?:#\s*|(?:APT|STE|SUITE|UNIT) #?)([A-Z0-9-]+))?$/.exec(lines[0])
    const route = /^([1-9]\d*) (COUNTY ROAD|CR|FM) (\d+[A-Z]?)$/.exec(lines[0])
    const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.zip))
    if ((mail || route) && lines.length === 1 && zip && !/^(00000|99999)$/.test(zip[1]) &&
        !/\b(?:[NS][EW]?|[EW]|UNIT|APT|STE|SUITE)\b/.test(mail?.[3] || '') &&
        !/\b(?:UNKNOWN|TBD|NONE|UNASSIGNED|NULL|REDACTED|CONFIDENTIAL|INVALID|VACANT)\b/.test(lines[0] + ' ' + upper(a.addr_city)) &&
        /^[A-Z][A-Z '-]+$/.test(upper(a.addr_city)) && /^[A-Z]{2}$/.test(upper(a.addr_state))) {
      await emit('normalized_address', {
        country_code: 'US', state_code: upper(a.addr_state), city_name: upper(a.addr_city),
        postal_code: zip[1], plus_four_postal_code: zip[2] || null, street_number: (mail || route)[1],
        street_pre_directional_text: mail?.[2] || null, street_name: mail ? mail[3] : route[2] + ' ' + route[3],
        street_suffix_type: title(mail?.[4]), street_post_directional_text: null,
        unit_identifier: mail?.[5] || null, route_number: route?.[3] || null,
      }, 'normalized_address_mail')
      await link(party + '_has_mailing_address', party, 'normalized_address_mail')
    }
  }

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

  // The layer reports one deed date per parcel. Deed_Seq is not a sale count.
  const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text(a.Deed_Date))
  const iso = date && [date[3], date[1], date[2]].join('-')
  if (iso && iso > '1900-01-01' && Date.parse(iso) <= Date.now() &&
      new Date(iso).toISOString().slice(0, 10) === iso) {
    await emit('sales_history', { ownership_transfer_date: iso })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = v => /^[A-Z0-9-]+$/i.test(text(v)) && /[1-9]/.test(v) ? text(v) : undefined
    const deed = { instrument_number: ref(text(a.Number).replace(/^DOC\s*#\s*/i, '')), volume: ref(a.Volume), page: ref(a.Page) }
    if (deed.instrument_number || deed.volume || deed.page) {
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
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
