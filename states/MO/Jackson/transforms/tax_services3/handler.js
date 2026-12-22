const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/Parcel_Information/FeatureServer/1/query'
const where = (id) => "PARID='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    !a ||
    a.PARID !== id ||
    a.parcel_id !== id ||
    a.Name?.replaceAll('-', '') !== id
  )
    throw invalidSourceRecord;
  if (
    a.CloakedParcel !== 0 ||
    a.HIDENAME !== 'N' ||
    a.RetiredByRecord ||
    a.RetiredRecord ||
    a.IsSeed
  )
    throw Error('Restricted or inactive parcel')
  if (!a.PARCEL_ADDRESS?.trim()) throw Error('No property address')
  return a
}

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'AVE BLVD ST RD TER PL LN DR CT CIR WAY TRL PKWY EXPY HWY SQ PT PASS LOOP TRFY FWY ROW WALK XING HLS VW CV PK PLZ PATH RUN HTS RDG'
    .split(' ')
    .filter((s) => s !== 'PK')
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
function address(line, city, state, zip, county = true) {
  const words = clean(line).replaceAll('.', '').split(' ')
  const number = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : null
  let unit = null,
    post = null
  if (
    words.length > 2 &&
    !suffixes.includes(words.at(-1)) &&
    !direction.test(words.at(-1))
  ) {
    unit = words.pop().replace(/^#/, '')
    if (/^(UNIT|APT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!/^[A-Z0-9-]*\d[A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))
      throw invalidSourceRecord;
  }
  if (direction.test(words.at(-1))) post = words.pop()
  const suffix = words.pop(),
    street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffixes.includes(suffix) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    !/^[A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    (county && state !== 'MO') ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /^00000/.test(zip) ||
    /\b(UNKNOWN|NONE|TBD|NOT ASSIGNED|NULL|UNASSIGNED|UNNAMED|UNK|VACANT|TEST|NO ADDRESS|ADDRESS PENDING|NA)\b/.test(
      [street, city, unit].join(' '),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: 'Jackson' } : {}),
    country_code: 'US',
  }
}

function writer({ input, writeJson, writeRelationship }, request) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const evidence = async (title) => {
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.source,
    )
    await emit('file', {
      name: title,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
  }
  return { link, emit, evidence }
}

async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const request = input.captures.captures.find(
    (c) => c.name === 'source',
  )?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.parcel_id
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    typeof id !== 'string' ||
    !/^\d{17}$/.test(id) ||
    filter?.length !== 1 ||
    filter[0] !== where(id)
  )
    throw invalidSourceRecord;
  const { link, emit, evidence } = writer(ctx, request)
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }

  const a = check(data, id)
  // Tyler separates street and city with two spaces for an empty unit, one for a printed unit.
  function parse(raw, county) {
    const parts =
      /^(.+?(?:\s(?:AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)))(?:\s+((?:(?:UNIT|APT|STE|SUITE) )?#?[A-Z0-9-]*\d[A-Z0-9-]*))?\s+([A-Z '-]+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(
        clean(raw),
      )
    if (!parts) throw Error('Unrecognized Jackson address')
    return address(
      parts[1] + (parts[2] ? ' ' + parts[2] : ''),
      parts[3],
      parts[4],
      parts[5],
      county,
    )
  }
  const site = parse(a.PARCEL_ADDRESS, true)
  const legal = clean(a.LEGDESC) || null
  const units = [...String(legal).matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  if (
    (a.ParcelSubtype === 2 && !site.unit_identifier) ||
    units.some((m) => m[1] !== site.unit_identifier)
  )
    throw invalidSourceRecord;
  const use = clean(a.LUC_DESC)
  const condo = a.ParcelSubtype === 2 || use === 'SF CONDO'
  const vacant = use === 'VACANT RES LAND'
  const prop = {
    parcel_identifier: id,
    property_type: condo
      ? 'Condominium'
      : use === 'SF RESIDENCE'
        ? 'SingleFamily'
        : vacant
          ? 'VacantLand'
          : 'LandParcel',
    property_legal_description_text: legal,
  }
  if (condo) prop.ownership_estate_type = 'Condominium'
  if (['SF RESIDENCE', 'SF CONDO', 'VACANT RES LAND'].includes(use))
    prop.property_usage_type = 'Residential'
  if (a.RecordName?.trim()) prop.subdivision = a.RecordName.trim()
  const year = (s) =>
    /^(18|19|20)\d{2}$/.test(s) && +s <= new Date().getUTCFullYear() + 1
      ? +s
      : null
  if (year(a.YRBLT)) prop.property_structure_built_year = year(a.YRBLT)
  if (year(a.EFFYR)) prop.property_effective_built_year = year(a.EFFYR)
  if (vacant && a.YRBLT) throw Error('Conflicting building data')
  if (vacant) prop.build_status = 'VacantLand'
  else if (a.YRBLT) prop.build_status = 'Improved'
  if (!year(a.TAXYR)) throw invalidSourceRecord;
  const tax = {
    tax_year: a.TAXYR,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  for (const [source, field] of [
    ['ASDVAL', 'property_assessed_value_amount'],
    ['TAXVAL', 'property_taxable_value_amount'],
    ['MKTVAL', 'property_market_value_amount'],
  ]) {
    if (a[source] == null) continue
    if (!Number.isFinite(a[source]) || a[source] < 0)
      throw Error('Invalid ' + source)
    tax[field] = a[source]
  }
  if (Object.keys(tax).length === 5) throw invalidSourceRecord;
  await evidence('Jackson County Missouri parcel assessment')
  await emit('property', prop)
  await attach('normalized_address', site)
  await link('property_has_file', 'property', 'file')
  await attach('tax', tax)
  const block = /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)/.exec(legal)?.[1] || null
  const lots = [
    ...String(legal).matchAll(
      /\bLOTS?\s+([A-Z0-9-]+(?:\s*&\s*[A-Z0-9-]+)*)(?!\s*TO\b)\b/g,
    ),
  ]
  const location = {
    block,
    lot: lots.length === 1 ? lots[0][1] : null,
    section: null,
    range: null,
    township: null,
  }
  const point = data.features[0].centroid
  if (point) {
    if (
      !(point.x > -95 && point.x < -93 && point.y > 38 && point.y < 40) ||
      data.spatialReference?.wkid !== 4326
    )
      throw Error('Unexpected Jackson centroid')
    location.latitude = point.y
    location.longitude = point.x
  }
  await attach('location', location)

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
