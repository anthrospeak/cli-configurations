const endpoint = 'https://gis.elpasotexas.gov/arcgis/rest/services/EPParcels/MapServer/0/query'
const text = v => (v ?? '').trim().replace(/\s+/g, ' ')
const upper = v => text(v).toUpperCase()
const valid = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const query = id => ({ where: ['PropID=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] })
const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNKNOWN|N A|NA|NONE GIVEN|UNDEFINED|NOT FOUND|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) #? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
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
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      placeholder.test(street) || /^(?:STREET|ROAD|ADDRESS|ST|RD|XX+|TBD)$/.test(street) ||
      / \d+$/.test(street) && !/^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) /.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(street)?.[1] || null }
}

function parcel(data, id) {
  const f = data.features?.[0]
  const a = f?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.PropID) || String(a.PropID) !== id ||
      !/^[A-Z][A-Z0-9]{14}$/.test(text(a.PIDN)))
    throw invalidSourceRecord;
  const number = upper(a.STRNUM)
  const street = upper(a.STREET)
  const type = upper(a.TYPE)
  if (!street || (type && !/^(?:DR|RD|AVE|ST|LN|BLVD|HWY|CT|PL|WAY|CIR|TRL|PKWY)$/.test(type)))
    throw invalidSourceRecord;
  const address = streetParts(number, '', street + (type ? ' ' + type : ''))
  // LOCADDRESS may describe the owner. Never import a suffix or unit from it.
  const other = /^(\d+[A-Z]?) (.+)$/.exec(upper(a.LOCADDRESS))
  if (!other) throw Error('Missing or ambiguous LOCADDRESS')
  const check = streetParts(other[1], '', other[2])
  for (const key of Object.keys(address)) {
    if (key === 'street_suffix_type' && !address[key]) continue
    if (address[key] !== check[key]) throw invalidSourceRecord;
  }
  const legal = text(a.LEGAL_DESC)
  if (/\b(?:CONDO(?:S|MINIUMS?)?|APT|UNIT|SUITE)\b/i.test(legal))
    throw invalidSourceRecord;
  return { a, legal, address: { ...address, country_code: 'US', state_code: 'TX', county_name: 'El Paso',
    city_name: null, postal_code: null, plus_four_postal_code: null } }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.parcel || captures.length !== 1 || captures[0].name !== 'parcel')
    throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const id = String(data.features?.[0]?.attributes?.PropID)
  const { a, legal, address } = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('City parcel and request disagree')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null, property_type: 'LandParcel' }
  if (text(a.Subdivision) && !placeholder.test(upper(a.Subdivision))) property.subdivision = text(a.Subdivision)
  await emit('property', property)
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'City of El Paso parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')
  const block = /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/i.exec(legal)
  const lot = /\bLOT ([A-Z0-9-]+)(?: \(|$)/i.exec(legal)
  await emit('location', { township: null, range: null, section: null, block: block?.[1] || null, lot: lot?.[1] || null })
  await link('property_has_location', 'property', 'location')
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Invalid City parcel projection')
  if (rings?.length === 1) {
    const ring = rings[0]
    if (ring.length < 4 || ring.some(([x, y]) => !(x > -106.7 && x < -105.9 && y > 31.35 && y < 32.01)) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) throw invalidSourceRecord;
    await emit('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const areas = [...legal.matchAll(/\(([0-9]+(?:\.\d+)?) SQ FT\)/gi)]
  if (areas.length === 1 && Number(areas[0][1]) >= 1) {
    const area = Number(areas[0][1])
    await emit('lot', {
      lot_size_acre: Number((area / 43560).toFixed(6)), lot_area_sqft: Math.round(area),
      lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const owner = text(a.NAMEREAL)
  if (!placeholder.test(upper(owner)) && /^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD)\.?$/i.test(owner) &&
      !/\b(?:ET AL|ETUX|TRUST|AND)\b/.test(owner)) {
    await emit('company', { name: owner, sunbiz_document_number: null })
    await link('company_has_property', 'company', 'property')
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
