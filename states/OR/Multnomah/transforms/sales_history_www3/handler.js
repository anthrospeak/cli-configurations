const url =
  'https://www3.multco.us/gisagspublic/rest/services/DART/Taxlots_Orion_Public/MapServer/0/query'
const idPattern = /^R[0-9]{6,9}$/
function taxlot(data, id) {
  if (
    !idPattern.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const f = data.features[0]
  if (f.attributes?.PROPID !== id || f.attributes.ACCOUNT_STATUS !== 'A')
    throw invalidSourceRecord;
  return f
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  DR: 'Dr',
  LN: 'Ln',
  RD: 'Rd',
  CT: 'Ct',
  TER: 'Ter',
  PL: 'Pl',
  WAY: 'Way',
  BLVD: 'Blvd',
  CIR: 'Cir',
  HWY: 'Hwy',
  PKWY: 'Pkwy',
  LOOP: 'Loop',
  PLZ: 'Plz',
  SQ: 'Sq',
  TRL: 'Trl',
  ALY: 'Aly',
  PATH: 'Path',
  ROW: 'Row',
  WALK: 'Walk',
  VW: 'Vw',
  PT: 'Pt',
  HTS: 'Hts',
  RTE: 'Rte',
  XING: 'Xing',
}
const placeholder =
  /\b(?:NONE|NULL|NA|N A|TO BE DETERMINED|UNLOCATED|NOT PROVIDED|NO STREET|PENDING|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|NOT AVAILABLE|NOT ASSIGNED|NO ADDRESS|UNDETERMINED|UNAVAILABLE|UNDEVELOPED|ADDRESS PENDING|NO NAME|UNDEFINED|UNSPECIFIED|UNADDRESSED|NOT APPLICABLE|LOT|TRACT|BOX|UNIT|APT|SUITE|STE|APARTMENT|LEVY CODE)\b/
function address(
  number,
  dir,
  name,
  suffix,
  unit,
  city,
  state,
  postal,
  site = true,
) {
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(postal)
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(number) ||
    !/^(?:[NS][EW]?|[EW])?$/.test(dir) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    placeholder.test(name) ||
    (suffix && !Object.hasOwn(suffixes, suffix)) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        placeholder.test(unit) ||
        /^0+$/.test(unit))) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    (site && state !== 'OR') ||
    (postal &&
      (!zip ||
        /^(?:00000|99999)$/.test(zip[1]) ||
        (site && !/^97/.test(postal))))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(site ? { county_name: 'Multnomah' } : {}),
    city_name: city,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffixes[suffix] || null,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function situs(a) {
  const [num, dir, name, suffix, type, unit] = [
    a.SITUSNUM,
    a.SITUSDIR,
    a.SITUSNAME,
    a.SITUSSUFFIX,
    a.SITUSUNITTYPE,
    a.SITUSUNITNUM,
  ].map(clean)
  const line = [num, dir, name, suffix, type, unit].filter(Boolean).join(' ')
  if (
    clean(a.SITUSSUFFIX2) ||
    (type && !unit) ||
    (type && !/^(?:UNIT|APT|STE|SUITE|BLDG|SPACE|SPC|RM)$/.test(type)) ||
    clean(a.SITUSADDR).replace(/ *# */g, ' ').trim() !== line
  )
    throw invalidSourceRecord;
  const legalText = clean(a.LEGAL) + ' ' + clean(a.ADDLEGAL)
  if (/\bCONDO(?:MINIUM)?S?\b/.test(legalText)) {
    for (const m of legalText.matchAll(
      /\bUNIT\s*#?([A-Z0-9-]*\d[A-Z0-9-]*|[A-Z])\b/g,
    )) {
      if (m[1] !== unit) throw invalidSourceRecord;
    }
  }
  return address(
    num,
    dir,
    name,
    suffix,
    unit,
    clean(a.SITUSCITY),
    clean(a.SITUSSTATE),
    clean(a.SITUSZIP),
  )
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    request = captures[0]?.request
  const where = request?.multiValueQueryString?.where
  const id = where?.[0]?.match(/^PROPID='(R\d+)'$/)?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'taxlot' ||
    request.url !== url ||
    request.method !== 'GET' ||
    !id ||
    where.length !== 1 ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('taxlot'))
  const f = taxlot(data, id),
    a = f.attributes,
    site = situs(a)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.taxlot,
  )
  const legal = clean(a.LEGAL),
    extra = clean(a.ADDLEGAL)
  const desc =
    [legal, extra && !legal.endsWith(extra) ? extra : '']
      .filter(Boolean)
      .join(' ') || null
  const property = {
    parcel_identifier: id,
    property_legal_description_text: desc,
    property_type:
      site.unit_identifier && /CONDOMINIUM, UNIT/.test(legal)
        ? 'Unit'
        : 'LandParcel',
  }
  const usage = {
    'RP Residential': 'Residential',
    Commercial: 'Commercial',
    Industrial: 'Industrial',
    Agricultural: 'Agricultural',
  }[a.PROPERTY_TYPE]
  if (usage) property.property_usage_type = usage
  if (clean(a.ZONING)) property.zoning = clean(a.ZONING)
  if (a.IMP_COUNT > 0) property.build_status = 'Improved'
  if (a.IMPTYPE === 'ROW') property.structure_form = 'TownhouseRowhouse'
  if (Number.isInteger(a.UNITS) && a.UNITS > 0)
    property.number_of_units = a.UNITS
  if (
    Number.isInteger(a.ACTYEARBUILT) &&
    a.ACTYEARBUILT >= 1800 &&
    a.ACTYEARBUILT <= a.ROLLYEAR + 1
  )
    property.property_structure_built_year = a.ACTYEARBUILT
  const subdivision = legal.match(
    /^([^,]+), (?:LOT |BLOCK |INC .*? LOT |UNIT )/,
  )?.[1]
  if (subdivision && !/^SECTION /.test(subdivision))
    property.subdivision = subdivision
  const map = clean(a.MAPTAXLOT).match(
    /^(\d+[NS])(\d+[EW])(0[1-9]|[12]\d|3[0-6])/,
  )
  const location = {
    township: map?.[1] || null,
    range: map?.[2] || null,
    section: map?.[3] || null,
    block: clean(a.BLOCK) || null,
    lot: clean(a.TRACTLOT) || null,
  }
  if (
    Number.isFinite(a.xCentroid) &&
    Number.isFinite(a.yCentroid) &&
    a.xCentroid < -121 &&
    a.xCentroid > -124 &&
    a.yCentroid > 45 &&
    a.yCentroid < 46
  ) {
    location.longitude = a.xCentroid
    location.latitude = a.yCentroid
  }
  await emit('property', property)
  await emit('location', location)
  await emit('normalized_address', site)
  await emit('file', {
    name: 'Multnomah County DART tax lot ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  for (const target of ['file', 'location', 'address'])
    await link(
      'property_has_' + target,
      'property',
      target === 'address' ? 'normalized_address' : target,
    )
  // DART reports a sale date and a separate deed date. A deed alone does not establish a sale.
  // DART uses fixed PST (no daylight saving), so local midnight is 08:00 UTC.
  const dated =
    Number.isSafeInteger(a.SALE_DATE) &&
    (a.SALE_DATE - 28800000) % 86400000 === 0 &&
    a.SALE_DATE > Date.UTC(1900, 0, 1, 8) &&
    a.SALE_DATE < Date.UTC(2101, 0, 1) &&
    (!Number.isSafeInteger(a.ETLRecordUpdateDtTm) ||
      a.SALE_DATE <= a.ETLRecordUpdateDtTm) &&
    a.SALE_DATE !== 28800000
  const instrument = typeof a.INST_NUM === 'string' ? a.INST_NUM.trim() : ''
  const validInstrument = /^[A-Za-z0-9-]*[1-9][A-Za-z0-9-]*$/.test(instrument)
  const bundled =
    /\b(?:MULTI(?:PLE)?[ -]?(?:TAX[ -]?)?(?:LOT|PARCEL|ACCOUNT)S?|GARAGE UNIT|(?:LOTS|PARCELS|ACCOUNTS|UNITS)\b|(?:LOT|PARCEL|TL) #?\d+\s*(?:TO|AND|&|,|-|\/)\s*(?:(?:LOT|PARCEL|TL) )?\d+)\b/.test(
      desc || '',
    )
  const priced = Number.isFinite(a.SALE_PRICE) && a.SALE_PRICE > 0 && !bundled
  if (dated || (a.SALE_DATE == null && priced && validInstrument)) {
    const sale = {
      ownership_transfer_date: dated
        ? new Date(a.SALE_DATE).toISOString().slice(0, 10)
        : null,
    }
    if (priced) sale.purchase_price_amount = a.SALE_PRICE
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('No dated sale or supported price')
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
