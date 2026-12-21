const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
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
    county_name: 'Pierce',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
// Pierce County GIS Tax Parcels. Terms apply to access and downstream use.
// https://matterhorn.piercecountywa.gov/Disclaimer/PierceCountyGISDataTermsofUse.pdf
const url =
  'https://services2.arcgis.com/1UvBaQ5y1ubjUPmd/arcgis/rest/services/Tax_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["TaxParcelNumber='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^(?!0+$)\d{10}$/.test(id) ||
    a.TaxParcelNumber !== id ||
    a.RetiredDate != null
  )
    throw invalidSourceRecord;
  // Delivery_Address, City_State and Zipcode form the mailing block.
  const site = address(a.Site_Address, a.TaxParcelUnit)
  if (
    (clean(a.TaxParcelUnitType) || /CONDO/i.test(a.TaxParcelType)) &&
    !site.unit_identifier
  )
    throw invalidSourceRecord;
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
          p.latitude > 46.6 &&
          p.latitude < 47.6 &&
          p.longitude > -124 &&
          p.longitude < -121
        ),
    )
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}
async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = data.features?.[0]?.attributes?.TaxParcelNumber
  const { a, site } = record(data, id)
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const legal = a.Legal_Description?.trim() || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (clean(a.Landuse_Description) === 'SINGLE FAMILY DWELLING') {
    property.property_type = 'SingleFamily'
    property.property_usage_type = 'Residential'
  }
  if (/\bPARKS?\b/.test(clean(a.Landuse_Description)) && /^76/.test(a.Use_Code))
    property.property_usage_type = 'Recreational'
  const description = clean(legal)
  const plat =
    /^SECTION \d+ TOWNSHIP \d+ RANGE \d+ QUARTER \d+ ([A-Z0-9 &'-]+): \1 L (\w+)(?: B (\w+))?(?: EASE OF RECORD)?$/.exec(
      description,
    )
  if (plat) property.subdivision = plat[1]
  await base(property, site, 'Pierce County GIS Tax Parcels')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const tr = /^SECTION (\d+) TOWNSHIP (\d+) RANGE (\d+)/.exec(clean(legal))
  const lb =
    /^SECTION \d+ TOWNSHIP \d+ RANGE \d+ QUARTER \d+ :? ?(?:LOT|L) (\w+) OF (?:LARGE LOT SUBD|SP) /.exec(
      description,
    )
  const loc = {
    section: tr?.[1] || null,
    township: tr?.[2] || null,
    range: tr?.[3] || null,
    lot: plat?.[2] || lb?.[1] || null,
    block: plat?.[3] || null,
  }
  if (a.Latitude != null || a.Longitude != null) {
    if (
      !Number.isFinite(a.Latitude) ||
      !Number.isFinite(a.Longitude) ||
      !(
        a.Latitude > 46.6 &&
        a.Latitude < 47.6 &&
        a.Longitude > -124 &&
        a.Longitude < -121
      )
    )
      throw invalidSourceRecord;
    loc.latitude = a.Latitude
    loc.longitude = a.Longitude
  }
  if (Object.values(loc).some(Boolean)) {
    await emit('location', loc)
    await link('property_has_location', 'property', 'location')
  }
  if (Number.isFinite(a.Land_Acres) && a.Land_Acres > 0) {
    await emit('lot', {
      lot_size_acre: a.Land_Acres,
      lot_type:
        a.Land_Acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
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

  // There is no tax year in this GIS record. Leave the year unset.
  const values = {
    property_land_amount: a.Land_Value,
    property_building_amount: a.Improvement_Value,
    property_taxable_value_amount: a.Taxable_Value,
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
