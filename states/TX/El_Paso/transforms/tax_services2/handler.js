const endpoint = 'https://services2.arcgis.com/fKvlzLJczghwPYHS/ArcGIS/rest/services/ElPasoCADWebService/FeatureServer/0/query'
// The appraisal layer publishes both a property number and a geographic account ID.
const geographic = id => typeof id === 'string' && /^[A-Z][A-Z0-9]{14}$/.test(id)
const validId = id => typeof id === 'string' && (/^[1-9]\d{0,9}$/.test(id) || geographic(id))
const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function query(id) {
  return {
    where: [geographic(id) ? "geo_id='" + id + "'" : 'prop_id=' + id], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || !Number.isSafeInteger(a?.prop_id) ||
      a.prop_id < 1 || String(a.prop_id) !== a.prop_id_text || upper(a.county) !== 'G01' ||
      !geographic(a.geo_id) || (geographic(id) ? a.geo_id : a.prop_id_text) !== id)
    throw invalidSourceRecord;
  // Disjoint polygons may repeat one parcel. Never choose one conflicting record.
  const seen = new Set()
  const metadata = /^(?:created_date|last_edited_date|ObjectID_1|CreationDate|Creator|EditDate|Editor|Shape__Area|Shape__Length)$/
  for (const { attributes: part } of data.features) {
    if (!Number.isSafeInteger(part?.ObjectID_1) || seen.has(part.ObjectID_1) ||
        [...Object.keys(a), ...Object.keys(part)].some(k => !metadata.test(k) && a[k] !== part[k]))
      throw Error('Duplicate feature or conflicting parcel parts')
    seen.add(part.ObjectID_1)
  }
  return a
}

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

// Parse only situs fields. The separate addr_* and zip fields belong to the owner.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts = /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) )?([A-Z0-9-]+))?$/.exec(tail)
  if (!street || !parts || (parts[1] && !direction.test(parts[1]) && / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) || (parts[2] && !/\d|#|\b(?:UNIT|STE|APT|SUITE)\b/.test(tail)) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]+$/.test(city)) || placeholder.test(city) ||
      (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1]))))
    throw invalidSourceRecord;
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const tags = [...legal.matchAll(/\b(?:SUITE|APT|APARTMENT|UNIT)\s+#?([A-Z0-9-]+)/g)]
  if (tags.some(m => m[1] !== address.unit_identifier)) throw invalidSourceRecord;
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal)) {
    if (!address.unit_identifier) throw invalidSourceRecord;
  }
  return { ...address, country_code: 'US', state_code: upper(a.situs_state), county_name: 'El Paso',
    city_name: city || null, postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.parcel || captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const selector = request.multiValueQueryString?.where?.[0]
  const id = selector?.startsWith('geo_id=') ? feature?.attributes?.geo_id : feature?.attributes?.prop_id_text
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
  const plat = /^(?:BLK|BLOCK) ([A-Z0-9-]+) (.+?) LOT ([A-Z0-9-]+)$/i.exec(legal)
  const block = text(a.block) || plat?.[1]
  const lot = /\bLOT\s+[A-Z0-9-]+\b/i.test(legal) ? text(a.tract_or_lot) || plat?.[3] : null
  if (plat && (block !== plat[1] || lot !== plat[3])) throw invalidSourceRecord;
  if (plat) property.subdivision = plat[2]
  const coords = data.features.length === 1 ? feature.centroid : null
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -106.7 && x < -105.9 && y > 31.35 && y < 32.01
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid El Paso CAD coordinates')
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
  await emit('file', { name: 'El Paso CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27') })
  await link('property_has_file', 'property', 'file')

  // owner_tax_yr identifies the appraisal roll. Market value is not a bill.
  const year = a.owner_tax_yr
  const values = [a.land_val, a.imprv_val, a.market]
  if (values.some(v => v != null && (!Number.isFinite(v) || v < 0)) ||
      (values.every(v => v != null) && Math.abs(a.market - a.land_val - a.imprv_val) > 0.01))
    throw Error('Invalid or inconsistent El Paso appraisal values')
  if (Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear() + 1 && values.some(v => v != null)) {
    await emit('tax', { tax_year: year, property_building_amount: a.imprv_val ?? null,
      property_land_amount: a.land_val ?? undefined, property_market_value_amount: a.market ?? undefined,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null })
    await link('property_has_tax', 'property', 'tax')
  }
  else throw Error('Missing El Paso appraisal year or values')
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
