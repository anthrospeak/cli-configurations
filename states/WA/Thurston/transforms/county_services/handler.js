const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
// WaTech Current Parcels. COUNTY_NM uses the coded domain 67 = Thurston.
const url =
  'https://services.arcgis.com/jsIt88o09Q0r1j8h/ArcGIS/rest/services/Current_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["FIPS_NR='067' AND PARCEL_ID_NR='067-" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (
    a.FIPS_NR !== '067' ||
    a.COUNTY_NM !== '67' ||
    a.PARCEL_ID_NR !== '067-' + id ||
    a.ORIG_PARCEL_ID !== id ||
    (a.DATA_LINK &&
      a.DATA_LINK !==
        'https://tcproperty.co.thurston.wa.us/propsql/basic.asp?fe=PR&pn=' + id)
  )
    throw invalidSourceRecord;
  return address(
    a.SITUS_ADDRESS,
    a.SUB_ADDRESS,
    a.SITUS_CITY_NM,
    a.SITUS_ZIP_NR,
  )
}
function record(data, id) {
  if (
    typeof id !== 'string' ||
    !/^(?!0+$)\d{11}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const site = parcel(a, id)
  return { a, site }
}
function evidence(input, id) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'account' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([name, [value]]) =>
        name +
        '=' +
        encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (
    input.captures.sourceUrl !==
    url + (url.endsWith('/property') ? '/' : '') + '?' + encoded
  )
    throw invalidSourceRecord;
  return req
}
function writers({ input, writeJson, writeRelationship }, req) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function base(property, site, label) {
    await writeJson('source_http_request', req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.account,
    )
    await emit('property', property)
    await emit('normalized_address', site)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('file', {
      name: label + ' ' + property.parcel_identifier,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
    await link('property_has_file', 'property', 'file')
  }
  return { base, link, emit }
}
async function location(data, emit, link) {
  const { x, y } = data.features[0].centroid || {}
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -124 ||
    x >= -122 ||
    y <= 46.7 ||
    y >= 47.3
  )
    throw Error('Missing or invalid Thurston centroid')
  await emit('location', {
    longitude: x,
    latitude: y,
    section: null,
    township: null,
    range: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
}
async function boundary(data, emit, link) {
  const rings = data.features[0].geometry?.rings
  // Only a simple polygon can be represented without dropping holes or islands.
  if (!rings || rings.length !== 1) return
  const polygon = rings[0].map(([longitude, latitude]) => ({
    longitude,
    latitude,
  }))
  if (
    data.spatialReference?.wkid !== 4326 ||
    polygon.length < 4 ||
    JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
    polygon.some(
      (p) =>
        !(
          p.latitude > 46.7 &&
          p.latitude < 47.3 &&
          p.longitude > -124 &&
          p.longitude < -122
        ),
    )
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}
async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = data.features?.[0]?.attributes?.ORIG_PARCEL_ID
  const { a, site } = record(data, id)
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const property = {
    parcel_identifier: a.ORIG_PARCEL_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if ([11, 12, 13, 14, 15, 18].includes(a.LANDUSE_CD))
    property.property_usage_type = 'Residential'
  if ([53, 59].includes(a.LANDUSE_CD))
    property.property_usage_type = 'Commercial'
  if (a.LANDUSE_CD === 11) property.property_type = 'SingleFamily'
  if (a.LANDUSE_CD === 18) property.property_type = 'MiscellaneousResidential'
  if (a.LANDUSE_CD === 13) property.structure_form = 'MultiFamily5Plus'
  if (a.LANDUSE_CD === 76) property.property_usage_type = 'Recreational'
  if (a.LANDUSE_CD === 14) property.ownership_estate_type = 'Condominium'
  await base(property, site, 'Washington State Current Parcels')
  await emit('parcel', { parcel_identifier: a.ORIG_PARCEL_ID })
  await link('property_has_parcel', 'property', 'parcel')
  await location(data, emit, link)

  // There is no tax year in this GIS record. Leave the year unset.
  const values = {
    property_land_amount: a.VALUE_LAND,
    property_building_amount: a.VALUE_BLDG,
  }
  const amounts = Object.values(values).filter((v) => v != null)
  if (amounts.some((v) => !Number.isFinite(v) || v < 0))
    throw Error('Invalid GIS value')
  if (amounts.length) {
    const tax = {
      tax_year: null,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    for (const [field, value] of Object.entries(values))
      if (value != null) tax[field] = value
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
  await boundary(data, emit, link)
  if (a.DATA_LINK) {
    await emit(
      'file',
      {
        name: 'Thurston County property information',
        original_url: a.DATA_LINK,
      },
      'file_assessor',
    )
    await link('property_has_file', 'property', 'file_assessor')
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
