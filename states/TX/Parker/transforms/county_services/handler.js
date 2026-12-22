const endpoint = 'https://services.arcgis.com/79g1H99xInKSRRK3/arcgis/rest/services/ParkerCADWebService/FeatureServer/0/query'
const validId = id => typeof id === 'string' && /^[1-9]\d{0,8}$/.test(id)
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
      String(a.prop_id) !== id || text(a.county) !== 'PAR' ||
      !/^\d{5}\.\d{3}\.\d{3}\.\d{2}$/.test(text(a.geo_id)) || text(a.prop_id_text) !== text(a.geo_id) ||
      text(a.map_id) !== 'R' + id.padStart(9, '0'))
    throw invalidSourceRecord;
  return a
}

// Parker's addr_* and zip columns belong to the owner. Use only situs_* here.
// Reject unexplained locality codes in the suffix column. Never supply a missing suffix.
function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  let suffix = upper(a.situs_street_sufix)
  const city = upper(a.situs_city)
  const zip = /^0*$/.test(text(a.situs_zip)) ? null : /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const raw = upper(a.situs_street)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  let street = unit ? raw.slice(0, unit.index) : raw
  const embedded = / (ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.exec(street)
  if (embedded) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street suffixes')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:FM|FM RD|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:TEST|VARIOUS|T B D|MULTIPLE|MISSING|NONE|NA|N A|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v.replaceAll('.', ''))) || /^0+$/.test(unit?.[1]) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (!/^0*$/.test(text(a.situs_zip)) && (!zip || !/^7[5-9]\d{3}$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && !/^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(suffix)))
    throw invalidSourceRecord;
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal + ' ' + upper(a.abs_subdv_cd))) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!unit || units.some(m => m[1] !== unit[1])) throw invalidSourceRecord;
  }
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Parker', city_name: city || null,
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
  const id = String(feature?.attributes?.prop_id)
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  const original = endpoint + '?' + Object.entries(expected).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
  if (input.captures.sourceUrl !== original || captures[0].type !== 'json' ||
      captures[0].path !== 'captures/parcel.json' || Object.keys(request).length !== 3 ||
      request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw invalidSourceRecord;
  const address = situs(a)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(text).filter(Boolean).join(' ')
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: address.unit_identifier && /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  // The 20-character code column also carries survey abstracts and
  // truncated labels. Preserve only intact subdivision names on platted lots.
  const subdivision = text(a.abs_subdv_cd)
  if (/[A-Za-z]/.test(subdivision) && subdivision.length > 1 && subdivision.length < 20 &&
      !/\b(?:ABST|ABSTRACT|SURVEY|UNKNOWN|NONE|NULL|TBD)\b/i.test(subdivision))
    property.subdivision = subdivision
  const printedBlock = /(?:^|, )BLK: *([^,]+)(?:,|$)/.exec(legal)?.[1]?.trim()
  const printedLot = /^LOT: *([^,]+)(?:,|$)/.exec(legal)?.[1]?.trim()
  const block = text(a.Block) || printedBlock
  const lot = text(a.tract_or_lot) || printedLot
  if ((printedBlock && printedBlock !== block) || (printedLot && printedLot !== lot))
    throw invalidSourceRecord;
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -98.1 && x < -97.5 && y > 32.5 && y < 33.1
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Parker CAD coordinates')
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
  await emit('file', { name: 'Parker CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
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
  const acres = a.legal_acreage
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
  const title = v => v ? v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase()) : null
  const parties = []
  if (/^[A-Z0-9 &.,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD)\.?$/i.test(owner) &&
      !/\b(?:ET AL|ETUX|TRUST|AND|(?:LLC|INC|CORP|LP|LTD) &)\b/.test(owner)) {
    await emit('company', { name: owner, sunbiz_document_number: null })
    parties.push(['company','company'])
  } else if (!/\b(?:ET|ESTATE|TRUST|ETUX|ETAL|LLC|INC|CORP|LP|LTD|BANK|HOMES|HOLDINGS|GROUP|COMPANY|INVESTMENTS|UNKNOWN|REDACTED|CONFIDENTIAL|AND|CITY|COUNTY|DISTRICT|CHURCH)\b/.test(owner)) {
    // Joint file-as entries often omit the second surname. Never supply one.
    const names = owner.split(' & ').map(n => /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ([A-Z]+))?$/.exec(n))
    const explicit = names.every(m => m && m[3]?.length === 1) ? names : [names[0]]
    for (const person of explicit.filter(Boolean)) {
      if (/^(?:JR|SR|II|III)$/.test(person[3])) continue
      const key = 'person_' + parties.length
      await emit('person', { last_name: title(person[1]), first_name: title(person[2]), middle_name: title(person[3]),
        prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null }, key)
      parties.push(['person',key])
    }
  }
  if (parties.length) {
    for (const [type,key] of parties) await link(type + '_has_property', key, 'property')
    const line = [a.addr_line1, a.addr_line2, a.addr_line3].map(upper).filter(Boolean).join(' ')
    const mail = /^([1-9]\d*) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+) (RD|ST|LN|CT|DR|AVE|BLVD|TRL|PL|WAY|CIR|STREET|PKWY|HWY)(?: ([NS][EW]?|[EW]))?(?: (?:APT|BLDG|SUITE|STE|UNIT|#) ?([A-Z0-9-]+))?$/.exec(line)
    const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(text(a.zip))
    if (mail && zip && !/^(00000|99999)$/.test(zip[1]) &&
        !/\b(?:[NS][EW]?|[EW]|UNKNOWN|UNIT|APT|STE|UNASSIGNED|TBD|REDACTED|NONE|INVALID|NULL|NA|MISSING)\b/.test(mail[3] + ' ' + upper(a.addr_city)) &&
        /^[A-Z][A-Z '-]+$/.test(upper(a.addr_city)) && /^[A-Z]{2}$/.test(upper(a.addr_state))) {
      await emit('normalized_address', {
        country_code: 'US', state_code: upper(a.addr_state), city_name: upper(a.addr_city),
        postal_code: zip[1], plus_four_postal_code: zip[2] || null, street_number: mail[1],
        street_pre_directional_text: mail[2] || null, street_name: mail[3],
        street_suffix_type: mail[4] === 'STREET' ? 'St' : title(mail[4]),
        street_post_directional_text: mail[5] || null, unit_identifier: mail[6] || null, route_number: null,
      }, 'normalized_address_mail')
      for (const [type,key] of parties) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)) ||
      (values.every(v => v != null) && Math.abs(a.market - a.land_val - a.imprv_val) > 0.01))
    throw Error('Invalid or inconsistent Parker appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.imprv_val ?? null,
      property_land_amount: a.land_val ?? undefined, property_market_value_amount: a.market ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }

  // The layer reports one deed date per parcel. Deed_Seq is not a sale count.
  const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text(a.Deed_Date))
  const iso = date && [date[3], date[1], date[2]].join('-')
  if (iso && !/^P-/i.test(text(a.Number)) && iso > '1900-01-01' && Date.parse(iso) <= Date.now() &&
      new Date(iso).toISOString().slice(0, 10) === iso) {
    await emit('sales_history', { ownership_transfer_date: iso })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = v => /^[A-Z0-9-]+$/i.test(text(v)) && /[1-9]/.test(v) ? text(v) : undefined
    const deed = { instrument_number: ref(a.Number), volume: ref(a.Volume), page: ref(a.Page) }
    if (Object.values(deed).some(Boolean)) {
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
