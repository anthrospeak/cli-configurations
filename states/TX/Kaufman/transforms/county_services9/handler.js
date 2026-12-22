const endpoint = 'https://services9.arcgis.com/26s7bQ5Q51Gt4J2Q/arcgis/rest/services/KaufmanCADWebService/FeatureServer/0/query'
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
      String(a.prop_id) !== id || a.prop_id_text !== id || text(a.county) !== 'KC')
    throw invalidSourceRecord;
  return a
}

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /^(?:NOT ON FILE|ADDRESS PENDING|NO PHYSICAL ADDRESS|NOT AVAILABLE|UNLOCATED|MULTIPLE|TBC|T\.B\.D\.)$|\b(?:UNDEFINED|RESTRICTED|WITHHELD|TEST|DUMMY|PLACEHOLDER|NOT SET|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE|HOUSE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix = suffixes[last] || (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(last)
      ? last[0] + last.slice(1).toLowerCase() : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (/^(?:ST|STREET|ROAD|RD|DR|BLVD|LN|AVE|CT|HWY|PKWY|WAY|LOOP|PL|TRAIL|CIR|TER)$/.test(street) ||
      !/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b/.test(street) || (!/^(?:CO|COUNTY) RD \d+[A-Z]?$/.test(street) && /\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street)) ||
      placeholder.test(street) || (unit && (placeholder.test(unit[1]) || /^(?:0+|APT|APARTMENT|STE|SUITE|UNIT|BLDG|HOUSE)$/.test(unit[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts = /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) )?([A-Z0-9-]+))?$/.exec(tail)
  if (!street || !parts || (parts[1] && parts[2] && direction.test(parts[2]) && !/UNIT|STE|APT|SUITE|#/.test(tail)) ||
      /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) || (parts[1] && !direction.test(parts[1]) && / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) || (parts[2] && !(parts[1] && /^[A-Z]$/.test(parts[2])) && !/\d|#|\b(?:UNIT|STE|APT|SUITE)\b/.test(tail)) ||
      (text(a.situs_state) && upper(a.situs_state) !== 'TX') || (city && !/^[A-Z][A-Z '-]+$/.test(city)) || placeholder.test(city) ||
      (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1]))))
    throw invalidSourceRecord;
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  // Unit references after a lot description may identify the premises.
  // A subdivision unit preceding BLOCK or LOT is not a situs unit.
  const trailingUnits = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)(?![A-Z0-9-])/g)]
    .filter(m => !/\b(?:BLOCK|BLK|LOT)\b/.test(legal.slice(m.index)))
  if ([...suites, ...trailingUnits].some(m => m[1] !== address.unit_identifier))
    throw invalidSourceRecord;
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some(m => m[1] !== address.unit_identifier))
      throw invalidSourceRecord;
  }
  // The KC parcel layer fixes the county and state, even when situs_state is empty.
  return { ...address, country_code: 'US', state_code: 'TX', county_name: 'Kaufman',
    city_name: city || null, postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.parcel || captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const id = feature?.attributes?.prop_id_text
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  const url = endpoint + '?' + Object.entries(expected).map(([k, v]) => k + '=' + encodeURIComponent(v[0])).join('&')
  if (input.captures.sourceUrl !== url) throw invalidSourceRecord;
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const address = situs(a)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(text).filter(Boolean).join(' ')
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (/\bLIFE ESTATE\b/i.test(legal)) property.ownership_estate_type = 'LifeEstate'
  // S codes denote subdivisions. A codes denote abstracts whose tract is not a lot.
  const subdivision = /^S\d+/.test(a.abs_subdv_cd) && /^(.+?), (?:BLOCK|BLK|LOT)\s+\S/i.exec(legal)?.[1]
  if (subdivision) property.subdivision = subdivision
  const legalLot = /\bLOT +(.+?)(?=;|, |$)/i.exec(legal)?.[1]
  const legalBlock = /\b(?:BLOCK|BLK) +(.+?)(?=, LOT|, &|;|$)/i.exec(legal)?.[1]
  const block = text(a.block) || legalBlock
  const lot = /\bTRACT\b/i.test(legal) ? null : text(a.tract_or_lot) || legalLot
  if ((legalLot && lot && legalLot !== lot) || (legalBlock && block !== legalBlock))
    throw invalidSourceRecord;
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -96.6 && x < -95.95 && y > 32.04 && y < 32.91
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Kaufman CAD coordinates')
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
  await emit('file', { name: 'Kaufman CAD parcel ' + id, original_url: url.replaceAll('*', '%2A') })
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
  // Shape__Area is stored in the native CRS (2279), in square feet.
  const legalSize = a.legal_acreage
  if ([legalSize, a.Shape__Area].some(n => n != null && (!Number.isFinite(n) || n < 0)))
    throw Error('Invalid Kaufman parcel area')
  const stated = /(?:^| )(\d*\.?\d+) AC(?:RES|S)?\b/i.exec(legal)
  const conflict = stated && legalSize > 0 && Math.abs(Number(stated[1]) - legalSize) > 0.00001
  const measured = data.geometryProperties?.units === 'esriFeet' &&
    data.geometryProperties.shapeAreaFieldName === 'Shape__Area' ? a.Shape__Area : null
  const sqft = legalSize > 0 ? legalSize * 43560 : measured
  const acres = legalSize > 0 ? legalSize : Number((sqft / 43560).toFixed(6))
  if (!conflict && Number.isFinite(acres) && acres > 0 && Math.round(sqft) >= 1) {
    await emit('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(sqft),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }

  // File-as is the current owner, not necessarily a party named in the deed.
  const owner = text(a.file_as_name)
  // A trailing or abbreviated co-owner does not establish their surname.
  const firstOwner = owner.split(/ &(?: |$)/)[0]
  const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ([A-Z]))?$/.exec(firstOwner)
  const title = v => v ? v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase()) : null
  let party
  if (!placeholder.test(upper(owner)) && /^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/i.test(owner) && !/\b(?:ET AL|ETUX|TRUST|AND)\b/.test(owner)) {
    party = 'company'
    await emit(party, { name: owner, sunbiz_document_number: null })
  } else if (person && !placeholder.test(owner) && !/\b(?:CITY|COUNTY|CHURCH|BANK|FOUNDATION|SCHOOL|PARTNERS|HOLDINGS|PROPERTIES|COMPANY|LAND|CONSTRUCTION|CORP|LTD|LP|ASSOCIATION|ESTATE|TRUST|ETUX|ETAL|JR|SR|III|II|LLC|INC|UNDEFINED|RESTRICTED|WITHHELD|TEST|DUMMY|PLACEHOLDER|NOT SET|UNKNOWN|REDACTED|CONFIDENTIAL)\b/.test(owner)) {
    party = 'person'
    await emit(party, { last_name: title(person[1]), first_name: title(person[2]), middle_name: title(person[3]),
      prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null })
  }
  if (party) {
    await link(party + '_has_property', party, 'property')
    const lines = [a.addr_line1, a.addr_line2, a.addr_line3].map(upper).filter(Boolean)
    if (lines.length === 2 && /^(?:APT|UNIT|STE|SUITE) #?[A-Z0-9-]+$/.test(lines[1]))
      lines.splice(0, 2, lines.join(' '))
    if (lines.length === 2 && /^C\/O .+/.test(lines[0])) lines.shift()
    const mail = /^([1-9]\d*) (.+)$/.exec(lines[0] || '')
    const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.zip))
    if (lines.length === 1 && mail && zip && !/^(00000|99999)$/.test(zip[1]) &&
        /^[A-Z][A-Z '-]+$/.test(upper(a.addr_city)) && !placeholder.test(upper(a.addr_city)) &&
        /^[A-Z]{2}$/.test(upper(a.addr_state))) {
      let mailing
      try { mailing = streetParts(mail[1], '', mail[2]) } catch { /* Nonstandard mailing line. */ }
      if (mailing?.street_suffix_type) {
        await emit('normalized_address', { ...mailing, country_code: 'US', state_code: upper(a.addr_state),
          city_name: upper(a.addr_city), postal_code: zip[1], plus_four_postal_code: zip[2] || null },
          'normalized_address_mail')
        await link(party + '_has_mailing_address', party, 'normalized_address_mail')
      }
    }
  }

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)) ||
      (values.every(v => v != null) && Math.abs(a.market - a.land_val - a.imprv_val) > 0.01))
    throw Error('Invalid or inconsistent Kaufman appraisal values')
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
    const deed = { instrument_number: ref(a.Number), volume: ref(a.Volume), page: ref(a.Page) }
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
