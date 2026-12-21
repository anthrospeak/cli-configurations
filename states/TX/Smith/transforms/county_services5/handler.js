const endpoint = 'https://services5.arcgis.com/KgTmADyzXWOLUPKd/arcgis/rest/services/Parcels/FeatureServer/0/query'
const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const upper = v => text(v).toUpperCase()
const key = id => typeof id !== 'string' ? null : /^R(?!0+$)\d{6,8}$/.test(id) ? 'PIN' :
  /^PID-[1-9]\d{0,7}$/.test(id) ? 'PARCELID' : /^[1-9]\d{17}$/.test(id) ? 'ACCOUNT' : null
function query(id) {
  return {
    where: [key(id) + "='" + id + "'"], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!key(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || a?.[key(id)] !== id || key(a.PIN) !== 'PIN' ||
      key(a.PARCELID) !== 'PARCELID' || key(a.ACCOUNT) !== 'ACCOUNT')
    throw invalidSourceRecord;
  return a
}
function situs(a) {
  const name = upper(a.STREET), suffix = upper(a.SUFFIX), city = upper(a.POSTAL_CITY)
  const pre = upper(a.PRE_DIR), post = upper(a.POST_DIR), zip = text(a.ZIPCODE)
  const street = [pre, name, suffix, post].filter(Boolean).join(' ')
  const number = String(a.NUMBER) + upper(a.ADDRNUMSUF)
  const absent = /\b(?:UNK|UNKNOWN|NONE|NA|N A|TBD|T B D|VACANT|UNASSIGNED|UNAVAILABLE|UNNAMED|TEST|VARIOUS|MULTIPLE|PENDING|MISSING|NULL|REDACTED|CONFIDENTIAL|NO (?:ADDRESS|NAME|STREET)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|X+)\b/
  if (!Number.isSafeInteger(a.NUMBER) || !/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) || !/[A-Z]/.test(name) || absent.test(name) || absent.test(city) ||
      /\b(?:SUITE|APT|UNIT|STE|BLDG|LOT|BOX|AND)\b/.test(name) ||
      [pre,post].some(d => d && !/^(?:[NS][EW]?|[EW])$/.test(d)) ||
      (suffix && !/^[A-Z]{2,5}$/.test(suffix)) || (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
      (zip && !/^75\d{3}$/.test(zip)) || upper(a.FULLNAME) !== street ||
      ![number + ' ' + street, ...(pre ? [number + street] : [])].includes(upper(a.ADDRESS)))
    throw invalidSourceRecord;
  return { country_code: 'US', state_code: 'TX', county_name: 'Smith', city_name: city || null,
    postal_code: zip || null, plus_four_postal_code: null, street_number: number, street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null, street_post_directional_text: post || null, unit_identifier: null,
    route_number: /^(?:FM|C ?R|SH|HWY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)?.[1] || null }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const id = /^(?:PIN|PARCELID|ACCOUNT)='([^']+)'$/.exec(request.multiValueQueryString?.where?.[0])?.[1]
  const a = parcel(data, id)
  const q = request.multiValueQueryString
  const expected = query(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Parcel and capture request disagree')
  const address = situs(a)
  const property = { parcel_identifier: a[key(id)], property_type: 'LandParcel', property_legal_description_text: null }
  if (['Commercial','Residential'].includes(a.Type)) property.property_usage_type = a.Type
  const block = text(a.BLOCK), lot = text(a.LOT)
  const coords = feature.centroid
  const validPoint = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x > -95.65 && x < -94.95 && y > 32.05 && y < 32.72
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      (coords && !validPoint(coords.x, coords.y))) throw Error('Invalid Smith CAD coordinates')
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
  await emit('file', { name: 'Smith CAD parcel ' + id, original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: a[key(id)] })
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
  const acres = a.CALC_ACRE
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(a.Shape__Area || acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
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
