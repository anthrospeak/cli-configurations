const url =
  'https://gisprod10.co.fresno.ca.us/server/rest/services/FC_PARCEL_SELECT/MapServer/0/query'
// Request parcel and situs fields only. Exclude owner and correspondence columns.
const fields =
  'OBJECTID,APN,SOURCE_LAYER,ASSESS_IMP_VAL,ASSESS_LAND_VAL,HOMEOWNER_EXEMP,LOT_AREA,PERS_PROP_VAL,TAX_AREA_CODE,TOTAL_ASSESSED_VALUE,WORD_DESCRIPTION,RECORDING_DATE,INSTRUMENT_NUMBER,CONTRACT_NUMBER,CONTRACT_YEAR,NON_RENEWAL_YEAR,USE_HIGH_BEST,USE_PRIMARY,USE_SECONDARY,ADDRESS_FRACTION,ADDRESS_NUMBER,ADDRESS_UNIT,STREET_DIRECTION,STREET_NAME,STREET_POST_DIRECTION,STREET_TYPE,ADDRESS_STATUS,STREET_NO_NAME,SITEADDRESS1,SITEADDRESS2,LATITUDE,LONGITUDE,CONTRACT_TYPE,CONTRACT_ACRES'
function query(id) {
  return {
    where: ["APN='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  if (row?.APN !== id || row.SOURCE_LAYER !== 'PARCELS') throw invalidSourceRecord;
  if (
    row.ADDRESS_STATUS !== 'ACTIVE' ||
    !row.SITEADDRESS1?.trim() ||
    !row.SITEADDRESS2?.trim() ||
    !row.ADDRESS_NUMBER ||
    !row.STREET_NAME?.trim()
  )
    throw invalidSourceRecord;
  return row
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:0+|X+|N\/?A|UNKNOWN|UNK|NOT ASSIGNED|NO CITY ASSIGNED|NONE|NO ADDRESS|UNNAMED|NULL|VACANT|NO NAME|NOT AVAILABLE|NOT APPLICABLE|TEST|MULTIPLE|VARIOUS|PENDING|PLACEHOLDER|PRIVATE|TBD|UNASSIGNED|REDACTED|CONFIDENTIAL)$/
function address(r) {
  const number = clean(r.ADDRESS_NUMBER),
    fraction = clean(r.ADDRESS_FRACTION)
  const street = clean(r.STREET_NAME),
    pre = clean(r.STREET_DIRECTION),
    post = clean(r.STREET_POST_DIRECTION)
  const suffix = clean(r.STREET_TYPE),
    unit = clean(r.ADDRESS_UNIT)
  const locality = /^([A-Z][A-Z '-]*?) (9\d{4})(?:-(\d{4}))?$/.exec(clean(r.SITEADDRESS2))
  if (
    !locality ||
    missing.test(locality[1]) ||
    locality[2] === '99999' ||
    !/^[1-9]\d*$/.test(number) ||
    (fraction && !/^(?:[13]\/[24]|[A-Z])$/.test(fraction)) ||
    !/[A-Z]/.test(street) ||
    missing.test(street) ||
    (clean(r.STREET_NO_NAME) && clean(r.STREET_NO_NAME) !== clean(r.SITEADDRESS1)) ||
    /#|\b(?:APT|UNIT|STE|SUITE|P O BOX|PO BOX|UNASSIGNED|UNKNOWN)\b/.test(street) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || missing.test(unit))) ||
    ![pre, post].every((x) => !x || /^(?:[NS][EW]?|[EW])$/.test(x)) ||
    (suffix && !/^[A-Z]+$/.test(suffix))
  )
    throw invalidSourceRecord;
  if (
    clean([number, fraction, pre, street, suffix, post, unit].join(' ')) !== clean(r.SITEADDRESS1)
  )
    throw invalidSourceRecord;
  return {
    street_number: clean(number + ' ' + fraction),
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: locality[1],
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
    county_name: 'Fresno',
    state_code: 'CA',
    country_code: 'US',
  }
}
function geographic(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x > -121 && x < -118 && y > 35.8 && y < 37.7
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const id = /^APN='((?!00000000)\d{8}[A-Z]{0,2})'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    !id ||
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => q[k]?.length !== 1 || q[k][0] !== expected[k][0]) ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel')),
    r = parcel(data, id),
    site = address(r)
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    rings?.length !== 1 ||
    !geographic(r.LONGITUDE, r.LATITUDE)
  )
    throw invalidSourceRecord;
  const ring = rings[0]
  if (
    ring.length < 4 ||
    ring.some(([x, y]) => !geographic(x, y)) ||
    ring[0][0] !== ring[ring.length - 1][0] ||
    ring[0][1] !== ring[ring.length - 1][1]
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value, parent = 'property', relation = parent + '_has_' + name) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property') await link(relation, parent, name)
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  // WORD_DESCRIPTION often contains only a shortened street, not a legal description.
  // Fresno County General Plan background report §1.5 defines S01 as one residence.
  // FCPUC table A-1 (NAS Lemoore AICUZ) identifies FIE as field cropland.
  const usage =
    r.USE_PRIMARY === 'S01'
      ? { property_usage_type: 'Residential', number_of_units: 1 }
      : r.USE_PRIMARY === 'FIE'
        ? { property_usage_type: 'Agricultural' }
        : {}
  await emit('property', {
    ...usage,
    property_type: 'LandParcel',
    parcel_identifier: r.APN,
    property_legal_description_text: null,
  })
  await emit('normalized_address', site, 'property', 'property_has_address')
  await emit('parcel', { parcel_identifier: r.APN })
  await emit('location', {
    latitude: r.LATITUDE,
    longitude: r.LONGITUDE,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await emit(
    'geometry',
    { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
    'parcel',
  )
  const acres = r.LOT_AREA
  if (Number.isFinite(acres) && acres > 0)
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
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
