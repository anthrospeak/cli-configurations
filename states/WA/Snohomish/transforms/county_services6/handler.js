const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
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
      PLACE: 'Pl',
      LANE: 'Ln',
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
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}

// Snohomish County Assessor, current tax-year Parcels. Request only the
// assessment, property and situs fields. Do not use taxpayer mailing data.
const url =
  'https://services6.arcgis.com/z6WYi9VRHfgwgtyW/arcgis/rest/services/Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["PARCEL_ID='" + id + "'"],
    outFields: [
      'PARCEL_ID,STATUS,TAX_YEAR,USECODE,GIS_SQ_FT,STACKED,TVR,MKIMP,MKLND,MKTTL,SITUSLINE1,SITUSHOUSE,SITUSPREFX,SITUSSTRT,SITUSSTTYP,SITUSPOSTD,SITUSUNIT,SITUSCITY,SITUSSTATE,SITUSZIP',
    ],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (
    typeof id !== 'string' ||
    !/^(?!0+$)\d{14}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.PARCEL_ID !== id ||
    a.STATUS !== 'A' ||
    a.SITUSSTATE !== 'WA' ||
    !a.SITUSCITY ||
    !a.SITUSZIP
  )
    throw invalidSourceRecord;
  const line = [
    a.SITUSHOUSE,
    a.SITUSPREFX,
    a.SITUSSTRT,
    a.SITUSSTTYP,
    a.SITUSPOSTD,
  ]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const site = address(a.SITUSLINE1, a.SITUSUNIT, a.SITUSCITY, a.SITUSZIP)
  if (
    !site.city_name ||
    !site.postal_code ||
    clean(a.SITUSHOUSE) !== site.street_number ||
    clean(a.SITUSSTRT) !== site.street_name ||
    clean(a.SITUSPREFX) !== clean(site.street_pre_directional_text) ||
    clean(a.SITUSPOSTD) !== clean(site.street_post_directional_text) ||
    ![
      line,
      line + ' ' + clean(a.SITUSUNIT),
      line + ' #' + site.unit_identifier,
      line + ' UNIT ' + site.unit_identifier,
    ].includes(clean(a.SITUSLINE1))
  )
    throw invalidSourceRecord;
  if (
    !/^(19|20)\d\d$/.test(a.TAX_YEAR) ||
    ![a.MKIMP, a.MKLND, a.MKTTL, a.TVR].every(
      (x) => Number.isSafeInteger(x) && x >= 0,
    ) ||
    a.MKIMP + a.MKLND !== a.MKTTL
  )
    throw Error('Missing or inconsistent tax year or assessment')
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
  if (input.captures.sourceUrl !== url + '?' + encoded)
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
    x <= -122.5 ||
    x >= -120.85 ||
    y <= 47.7 ||
    y >= 48.36
  )
    throw Error('Missing or invalid Snohomish centroid')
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
          p.latitude > 47.7 &&
          p.latitude < 48.36 &&
          p.longitude > -122.5 &&
          p.longitude < -120.85
        ),
    )
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}

async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = data.features?.[0]?.attributes?.PARCEL_ID
  const { a, site } = record(data, id)
  const { base, emit, link } = writers(ctx, evidence(ctx.input, id))
  const property = {
    parcel_identifier: a.PARCEL_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (/^111 Single Family Residence - Detached\b/i.test(a.USECODE)) {
    property.property_type = 'SingleFamily'
    property.property_usage_type = 'Residential'
    property.structure_form = 'SingleFamilyDetached'
  }
  await base(property, site, 'Snohomish County Assessor Parcels')
  await location(data, emit, link)
  await emit('tax', {
    tax_year: Number(a.TAX_YEAR),
    property_taxable_value_amount: a.TVR,
    property_building_amount: a.MKIMP,
    property_land_amount: a.MKLND,
    property_market_value_amount: a.MKTTL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')

  await emit('parcel', { parcel_identifier: a.PARCEL_ID })
  await link('property_has_parcel', 'property', 'parcel')
  await boundary(data, emit, link)
  // The GIS area is for the entire polygon. Avoid assigning it to a stacked unit.
  if (
    property.structure_form === 'SingleFamilyDetached' &&
    !a.STACKED &&
    Number.isFinite(a.GIS_SQ_FT) &&
    a.GIS_SQ_FT >= 1
  ) {
    await emit('lot', {
      lot_area_sqft: Math.round(a.GIS_SQ_FT),
      lot_type: null,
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
