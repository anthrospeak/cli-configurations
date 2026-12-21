// Cochise County GIS, Cad_Parcel_TaxInfo. city, state and zip_code belong to the owner.
const url =
  'https://services6.arcgis.com/Yxem0VOcqSy8T6TE/arcgis/rest/services/Cad_Parcel_TaxInfo/FeatureServer/0/query'
const query = (id) => ({
  where: ["apn='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const valid = (id) => typeof id === 'string' && /^[1-9]\d{7}[A-Z]?$/.test(id)
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.apn !== id ||
    !/^R\d+$/.test(a.accountno) ||
    !Number.isInteger(a.tax_year) ||
    a.tax_year < 1900 ||
    a.tax_year > new Date().getUTCFullYear() + 1 ||
    !Number.isFinite(a.fcv) ||
    a.fcv < 0
  )
    throw invalidSourceRecord;
  return { a, site: address(a.situs_address) }
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const directions = /^(?:[NS][EW]?|[EW])$/
const suffixes = new Map(
  'Aly Ave Blvd Cir Ct Cv Cyn Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trl Way Walk Xing Pass Path Pt Row'
    .split(' ')
    .map((s) => [s.toUpperCase(), s]),
)
function address(raw, city = null, zip = null, unit = null) {
  let line = clean(raw).replace(/\./g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|MULTIPLE|VARIOUS|TBD|NONE|NULL|VACANT|UNADDRESSED|NOT AVAILABLE|NOT PROVIDED|REDACTED|WITHHELD|UNLOCATED|UNK|NA|N A|NO NAME|NO ADDRESS|NO SITUS|N\/A|UNAVAILABLE|NOT ASSIGNED|PO BOX|MISSING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const part = /\s+(?:#\s*|(?:APT|STE|UNIT|SUITE|LOT|SPACE|SPC|BLDG)\s+#?)([A-Z\d-]+)$/.exec(line)
  if (part) {
    if (unit && unit !== part[1]) throw invalidSourceRecord;
    unit = part[1]
    line = line.slice(0, part.index)
  }
  if (
    unit &&
    (!/^[A-Z\d]+(?:-[A-Z\d]+)*$/.test(unit) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|NULL|0+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const words = line.split(' ')
  const number = words.shift()
  const pre = words.length > 1 && directions.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.get(words.at(-1))
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|SPC|SPACE|BLDG|BOX|OR|AND)\b/.test(street) ||
    words.some((w) => suffixes.has(w)) ||
    (!suffix && /\d$/.test(street))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Cochise',
    state_code: 'AZ',
    country_code: 'US',
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  const request = docs[0]?.request
  const q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('assessment'))
  const id = data.features?.[0]?.attributes?.apn
  const { a, site } = parcel(data, id)
  if (
    docs.length !== 1 ||
    docs[0].name !== 'assessment' ||
    !input.capture_documents?.assessment ||
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(q).length !== 4 ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, rel = type) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
    if (type !== 'property') await link('property_has_' + rel, 'property', type)
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.assessment,
  )
  const legal = a.legal_text?.trim() || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.accttype))
    property.property_usage_type = a.accttype
  if (a.accttype === 'MH Affixed') property.property_type = 'ManufacturedHome'
  const location = { township: null, range: null, section: null, block: null }
  if (a.geo_x || a.geo_y) {
    const longitude = Number(a.geo_x),
      latitude = Number(a.geo_y)
    if (!(longitude >= -110.6 && longitude <= -109 && latitude >= 31.3 && latitude <= 32.5))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude })
  }
  // Preserve subdivision units in the plat name, never as dwelling units.
  if (legal && !/\.\.\./.test(legal)) {
    const plat = /^([A-Z][A-Z0-9 '-]*?) (?:[NSWE] \d+' OF |ALL OF )?LOTS? (.+)$/.exec(
      legal.replace(/\s+/g, ' '),
    )
    if (plat && !/\b(?:PCL|POR|SEC|PTN|BEG|SURFACE)\b/.test(plat[1])) {
      property.subdivision = plat[1]
      location.block = /\bBLK ([A-Z0-9]+)\b/.exec(plat[2])?.[1] ?? null
      location.lot = /^(\d+)(?: BLK [A-Z0-9]+)?$/.exec(plat[2])?.[1] ?? null
    }
    location.section = /\bSEC (\d{1,2})\b/.exec(legal)?.[1] ?? null
    if (/\bAFFIXED\/\d{4} - \d{4}\b/.test(legal)) {
      property.property_type = 'ManufacturedHome'
    }
  }
  await emit('property', property)
  await emit('normalized_address', site, 'address')
  await emit('location', location)
  await emit('file', {
    name: 'Cochise County GIS parcel ' + id,
    original_url:
      url +
      '?' +
      Object.entries(q)
        .map(
          ([k, v]) =>
            k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
        )
        .join('&'),
  })
  await emit('tax', {
    tax_year: a.tax_year,
    property_market_value_amount: a.fcv,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await emit('parcel', { parcel_identifier: id })
  // acres is explicitly dimensioned. parcel_size has no unit on this layer.
  if (Number.isFinite(a.acres) && a.acres > 0) {
    await emit('lot', {
      lot_size_acre: a.acres,
      lot_type:
        a.acres === 0.25
          ? null
          : a.acres > 0.25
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
