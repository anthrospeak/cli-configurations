const layer = 'https://gis.yuba.org/arcgis/rest/services/Public/Parcels_Public/MapServer/0/query'
const apn = /^(?!0{12}$)\d{12}$/

function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0]
  const a = feature?.attributes
  if (
    a?.APN !== id ||
    (a.FeeParcel?.trim() && a.FeeParcel.trim() !== id) ||
    (a.BKPG && a.BKPG.trim() !== id.slice(0, 6)) ||
    (a.PARCEL && a.PARCEL.trim() !== id.slice(6, 9))
  )
    throw invalidSourceRecord;
  return feature
}

const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  WAY: 'Way',
  SQUARE: 'Sq',
  RIDGE: 'Rdg',
  CROSSING: 'Xing',
  CREEK: 'Crk',
}
for (const value of Object.values(suffixes)) suffixes[value.toUpperCase()] = value
const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
const placeholder =
  /\b(UNNAMED|UNKNOWN|UNASSIGNED|UNDETERMINED|UNADDRESSED|UNDESIGNATED|TO BE DETERMINED|NO STREET|NOT AVAILABLE|NO SITUS|NO SITE|NOT PROVIDED|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|NONE|NULL|UNK|TBD|VACANT|UNINCORPORATED|ADDRESS PENDING|NA)\b/
function situs(line, locality) {
  if (placeholder.test(line + ' ' + locality)) throw Error('Placeholder address')
  const town = /^([A-Z][A-Z '.-]*) CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(locality)
  const street =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |STE |SUITE |UNIT |SPC |SPACE |#) *#?([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (!town || !street || /\b(UNIT|APT|STE|SUITE|SPACE|SPC|PO BOX|P O BOX)\b/.test(street[2]))
    throw invalidSourceRecord;
  if (
    (street[3] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(street[3])) ||
    /^(?:\d+ |P[.]? ?O[.]? BOX )/.test(street[2]) ||
    /\b(?:BLDG|BUILDING|FLOOR|RM|ROOM)\b/.test(street[2])
  )
    throw invalidSourceRecord;
  const words = street[2].replace(/\./g, '').split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes[words.at(-1)]
  if (suffix) words.pop()
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some((w) => direction.test(w)) ||
    !/[A-Z]/.test(words.join(' ')) ||
    (!suffix && !/^(?:STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(words.join(' ')))
  )
    throw Error('Ambiguous street or unmarked unit')
  return {
    street_number: street[1],
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: street[3] || null,
    route_number: null,
    city_name: town[1],
    postal_code: town[2] || null,
    plus_four_postal_code: town[3] || null,
    county_name: 'Yuba',
    state_code: 'CA',
    country_code: 'US',
  }
}
const clean = (value) => (value ?? '').trim().replace(/\s+/g, ' ')
function legalParts(text) {
  const survey =
    /\b(?:S|SEC|SECTION)[ -]+(\d{1,2}) (?:T|TWP|TOWNSHIP)[ -]+(\d+[NS]?) (?:R|RGE|RANGE)[ -]+(\d+[EW]?)\b/i.exec(
      text,
    )
  const lot = /^(?:L-|LOT )([A-Z0-9]+)(?: |$)/i.exec(text)
  const block = /\b(?:BLK|BLOCK)[ -]+([A-Z0-9]+)\b/i.exec(text)
  return {
    section: survey?.[1] || null,
    township: survey?.[2] || null,
    range: survey?.[3] || null,
    lot: lot?.[1] || null,
    block: block?.[1] || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const { captures, sourceUrl } = input.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const id = /^APN='(\d{12})'$/.exec(q?.where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    !apn.test(id) ||
    q.where.length !== 1 ||
    q.outFields.join() !== '*' ||
    q.returnGeometry.join() !== 'true' ||
    q.outSR.join() !== '4326'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('source'))
  const { attributes: a, geometry } = parcel(data, id)
  const site = situs(clean(a.Situs1).toUpperCase(), clean(a.Situs2).toUpperCase())
  const legal = clean(a.ParcelDescription) || clean(a.AsmtDescription)
  if (clean(a.AsmtDescription) && clean(a.AsmtDescription) !== legal)
    throw Error('Conflicting legal descriptions')
  const zoning = [...new Set([clean(a.Zoning1), clean(a.Zoning2)].filter(Boolean))]
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (zoning.length) property.zoning = zoning.join(' / ')
  if (Number.isInteger(a.DwellingUnits) && a.DwellingUnits >= 0)
    property.number_of_units = a.DwellingUnits
  const subdivision = /^L-\w+ TM (.+?) BOOK \d+/i.exec(legal)
  if (subdivision) property.subdivision = subdivision[1]

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('property', property)
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', legalParts(legal))
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Yuba County public parcel ' + id,
    original_url: sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')

  // The measured footprint and assessment can differ. Prefer assessment acreage.
  if (a.Acres_Asmt > 0 && a.Acres_Tax > 0 && a.Acres_Asmt !== a.Acres_Tax)
    throw Error('Conflicting tax and assessment acreage')
  const acres = [a.Acres_Asmt, a.Acres_Tax, a.CalculatedArea].find(
    (v) => Number.isFinite(v) && v > 0,
  )
  if (acres) {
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
    await link('property_has_lot', 'property', 'lot')
  }
  // A single polygon cannot encode holes or multipart parcels.
  if (geometry?.rings?.length === 1) {
    const ring = geometry.rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      ring[0].join() !== ring.at(-1).join() ||
      ring.some(([x, y]) => !(x >= -180 && x <= 180 && y >= -90 && y <= 90))
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (Number.isInteger(a.TaxYear) && a.TaxYear >= 1900 && a.TaxYear === a.AsmtRollYear) {
    await emit('tax', {
      tax_year: a.TaxYear,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', 'tax')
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
