const endpoint = 'https://services3.arcgis.com/GIIiqmeq0npieHV9/arcgis/rest/services/HuntCADWebService/FeatureServer/0/query'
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
      String(a.prop_id) !== id || a.prop_id_text !== id || text(a.county) !== 'GHT')
    throw invalidSourceRecord;
  return a
}

// Hunt's addr_* and zip columns belong to the owner. Use only situs_* here.
// Street names such as INDIAN CREEK are base names, never infer a suffix.
function situs(a) {
  const number = upper(a.situs_num)
  const pre = upper(a.situs_street_prefx)
  let suffix = upper(a.situs_street_sufix)
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const raw = upper(a.situs_street)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  let street = unit ? raw.slice(0, unit.index) : raw
  const embedded = / (ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.exec(street)
  if (embedded) {
    if (suffix && suffix !== embedded[1]) throw Error('Conflicting street suffixes')
    suffix = embedded[1]
    street = street.slice(0, embedded.index)
  }
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)
  const missing = /\b(?:NONE|NA|N A|UNK|UNKNOWN|UNASSIGNED|NOT PROVIDED|UNDEFINED|UNLOCATED|MULTIPLE|VARIOUS|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.situs_state) !== 'TX' || !/^[A-Z][A-Z '-]*$/.test(city) ||
      (!zip || !/^7[5-9]\d{3}$/.test(zip[1])) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && !/^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(suffix)))
    throw invalidSourceRecord;
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  if (/\bUNIT #?[A-Z0-9-]+|\bCONDO(?:S|MINIUMS?)?\b/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!unit || units.some(m => m[1] !== unit[1])) throw invalidSourceRecord;
  }
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Hunt', city_name: city || null,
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
  const subdivision = /^S\d+ (.+?) (?:BLK|BLOCK|LOT) /.exec(legal)
  if (subdivision) property.subdivision = subdivision[1]
  const section = /\bSEC(?:TION)? ([A-Z0-9-]+)\b/.exec(legal)?.[1]
  const block = text(a.Block)
  const lot = text(a.tract_or_lot)
  const printedBlock = /\bBL(?:OC)?K ([A-Z0-9-]+)\b/.exec(legal)?.[1]
  const printedLot = /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1]
  if ((printedBlock && block && printedBlock !== block) || (printedLot && lot && printedLot !== lot && !lot.startsWith(printedLot + " (")))
    throw invalidSourceRecord;
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -96.35 && x < -95.75 && y > 32.78 && y < 33.46
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Hunt CAD coordinates')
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
    await emit('location', { township: null, range: null, section: section || null, block: block || null, lot: lot || null,
      latitude: coords?.y, longitude: coords?.x })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', { name: 'Hunt CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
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
  function person(first, middle, last, suffix) {
    const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    return {
      first_name: title(first),
      middle_name: middle ? title(middle) : null,
      last_name: title(last),
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  function parties(label) {
    const name = upper(label).replace(/\s+ET AL\.?$/, '')
    if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|ESTATE OF|TRUSTEE|TRUST)\b/.test(name)) return []
    if ((/\b(LLC|LTD|L P|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name) || /^BANK OF [A-Z ]+$/.test(name)) &&
        !/[&]|\bAND\b/.test(name))
      return [['company', { name, sunbiz_document_number: null }]]
    // Hunt CAD files by surname first. A second given name alone does not establish a surname.
    const first = name.split(/\s*&\s*|\s+AND\b/)[0]
    if (
      /\b(?:HOMES?|ISD|BANK|BUILDERS|GROUP|PROPERTIES|HOLDINGS|COMPANY|CO|LLC|INC|INVESTMENTS|REALTY|PARTNERS|ASSOCIATION|SCHOOL|CHURCH|DISTRICT|CITY OF|ESTATE)\b/.test(
        first,
      )
    )
      return []
    const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?(?: (JR|SR|II|III|IV))?$/.exec(first)
    if (!m) return []
    const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
    return [['person', person(m[2], suffix === m[3] ? null : m[3], m[1], suffix)]]
  }

  const title = v => v ? v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase()) : null
  for (const [party, value] of parties(a.file_as_name)) {
    await emit(party, value)
    await link(party + '_has_property', party, 'property')
    const lines = [a.addr_line1, a.addr_line2, a.addr_line3].map(upper).filter(Boolean)
    const mail = /^([1-9]\d*) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+) (RD|ST|LN|CT|DR|AVE|BLVD|TRL|PL|WAY|CIR|STREET)(?: (?:APT|SUITE|STE|UNIT|#) ?([A-Z0-9-]+))?$/.exec(lines[0])
    const route = /^([1-9]\d*) ((?:COUNTY ROAD|FM|CR|HWY) (\d+[A-Z]?))$/.exec(lines[0])
    const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(text(a.zip))
    if ((mail || route) && lines.length === 1 && zip && !/^(00000|99999)$/.test(zip[1]) &&
        !/\b(?:[NS][EW]?|[EW]|UNKNOWN|UNIT|APT|STE)\b/.test(mail?.[3]) &&
        /^[A-Z][A-Z '-]+$/.test(upper(a.addr_city)) && /^[A-Z]{2}$/.test(upper(a.addr_state))) {
      await emit('normalized_address', {
        country_code: 'US', state_code: upper(a.addr_state), city_name: upper(a.addr_city),
        postal_code: zip[1], plus_four_postal_code: zip[2] || null, street_number: mail?.[1] || route[1],
        street_pre_directional_text: mail?.[2] || null, street_name: mail?.[3] || route[2],
        street_suffix_type: mail?.[4] === 'STREET' ? 'St' : title(mail?.[4]),
        street_post_directional_text: null, unit_identifier: mail?.[5] || null, route_number: route?.[3] || null,
      }, 'normalized_address_mail')
      await link(party + '_has_mailing_address', party, 'normalized_address_mail')
    }
  }

  // All Hunt map valuations are zeroed across the layer, including
  // improved sites. They cannot establish any actual tax or value.
  // The layer reports one deed date per parcel. Deed_Seq is not a sale count.
  const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text(a.Deed_Date))
  const iso = date && [date[3], date[1], date[2]].join('-')
  if (text(a.Deed_Date) && !iso) throw Error('Invalid Hunt deed date')
  if (iso && iso > '1900-01-01' && Date.parse(iso) <= Date.now() &&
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
  } else if (iso) throw Error('Invalid Hunt deed date')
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
