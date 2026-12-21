function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parts(id) {
  ensure(
    typeof id === 'string' &&
      id.trim() === id &&
      /^07(?:0[1-9]|1\d|2[0-2])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected an Essex PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  ensure(!/\d\.\d/.test(line), 'Ambiguous decimal in location')
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(
    /^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+([A-Z0-9].+)$/,
  )
  ensure(
    match &&
      !/\b(?:UNKNOWN|NOT AVAILABLE|NO LOCATION|PLACEHOLDER|UNSPECIFIED|UNLISTED|UNLOCATED|UNK|TBD|NOT PROVIDED|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  const tokens = match[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NW: 'NW',
    NE: 'NE',
    SE: 'SE',
    SW: 'SW',
  }
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    LA: 'Ln',
    SQ: 'Sq',
    SQUARE: 'Sq',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    MEWS: 'Mews',
    TER: 'Ter',
    TERRACE: 'Ter',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    PKWY: 'Pkwy',
    PLAZA: 'Plz',
    PLZ: 'Plz',
    TRL: 'Trl',
    OVAL: 'Oval',
  }
  const post =
    tokens.length > 2 && dirs[tokens.at(-1)] ? dirs[tokens.pop()] : null
  const end =
    tokens.length > 1 && suffix[tokens.at(-1)] ? suffix[tokens.pop()] : null
  const pre = tokens.length > 1 && dirs[tokens[0]] ? dirs[tokens.shift()] : null
  const name = tokens.join(' ')
  ensure(
    /^[A-Z0-9' -]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/^(NA|N A|NOT AVAILABLE|NOT APPLICABLE|TBA|TEST|NO NAME)$/.test(name) &&
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|0+|-+)$/.test(unit?.[1] || ''),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NULL|TBD|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Essex',
    municipality_name: municipality,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_name: name,
    street_suffix_type: end,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Civil Solutions myiDV, Essex County parcel layer. No owner, account or mailing fields.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/EssexCo/MapServer/3/query'
const fields =
  'MUN,BLOCK,LOT,QUAL,PAMS_PIN,Block_1,Lot_1,Qualifier,PAMSPIN,UNIQUEID,LEADLOT,ParcelAddress,HNUM,HADD,PropertyClass,YearConst,BldgDesc,BuildingSqft,NumDwell,NumCDwell,LandDesc,CACRES,Zoning,AddLots,Addlots2,New_AddLots,DeedBkNum,DeedBkPg,SalesCode,SalesDate,SalesPrice,SR1ACode,SoldPrice,DateSale,LastUpdate'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected a single Essex parcel',
  )
  const a = data.features[0].attributes
  function pair(key, raw) {
    const m = /^(\d{1,5})(?:\.(\d{1,4}))?$/.exec(key)
    ensure(m && typeof raw === 'string', 'Unsupported block or lot')
    const main = m[1].padStart(5, '0')
    ensure(
      clean(raw) === clean(main + (m[2] ? ' ' + m[2] : '')),
      'Assessment parcel component conflict',
    )
    return main + (m[2] || '').padStart(4, '0')
  }
  ensure(
    a.PAMS_PIN === id &&
      a.PAMSPIN === id &&
      a.BLOCK === block &&
      a.LOT === lot &&
      Object.hasOwn(a, 'QUAL') &&
      Object.hasOwn(a, 'Qualifier') &&
      clean(a.QUAL) === qual &&
      clean(a.Qualifier) === qual &&
      a.LEADLOT === id.replace(/_/g, '-') &&
      a.UNIQUEID ===
        [
          district,
          pair(block, a.Block_1),
          pair(lot, a.Lot_1),
          qual || '00000',
        ].join('-'),
    'Conflicting parcel keys',
  )
  ensure(
    typeof a.MUN === 'string' &&
      typeof a.ParcelAddress === 'string' &&
      typeof a.HNUM === 'string' &&
      typeof a.HADD === 'string' &&
      clean(a.HNUM) &&
      clean(a.HADD) &&
      clean(a.ParcelAddress) === clean(a.HNUM + ' ' + a.HADD),
    'Conflicting or incomplete property address',
  )
  const address = site(a.ParcelAddress, clean(a.MUN).toUpperCase())
  ensure(
    address.street_number === clean(a.HNUM) &&
      (clean(a.LandDesc) !== 'CONDO' || address.unit_identifier),
    'Unverified street number or unit',
  )
  return { a, address }
}
function transfer(a) {
  if (
    a.DateSale == null &&
    /^0*$/.test(clean(a.SalesDate)) &&
    !Number(a.SalesPrice) &&
    !a.SoldPrice &&
    !clean(a.DeedBkNum) &&
    !clean(a.DeedBkPg)
  )
    return null
  ensure(
    [a.DeedBkNum, a.DeedBkPg].every(
      (v) => typeof v === 'string' && /^[A-Z0-9]+$/.test(v) && !/^0+$/.test(v),
    ),
    'Incomplete deed',
  )
  ensure(
    Number.isSafeInteger(a.DateSale) &&
      a.DateSale % 86400000 === 0 &&
      Number.isSafeInteger(a.LastUpdate) &&
      a.DateSale <= a.LastUpdate,
    'Invalid deed date',
  )
  const date = new Date(a.DateSale).toISOString().slice(0, 10)
  ensure(
    date > '1900-01-01' &&
      date !== '1970-01-01' &&
      a.SalesDate === date.slice(5, 7) + date.slice(8) + date.slice(2, 4),
    'Conflicting deed dates',
  )
  const sale = { ownership_transfer_date: date }
  if (a.SalesPrice == null && a.SoldPrice == null) return sale
  ensure(
    typeof a.SalesPrice === 'string' &&
      /^\d+$/.test(a.SalesPrice) &&
      Number.isSafeInteger(a.SoldPrice) &&
      Number(a.SalesPrice) === a.SoldPrice,
    'Conflicting sale amounts',
  )
  // NJ SR1A 07 denotes improvement after assessment, not a combined sale.
  if (
    a.SoldPrice > 1 &&
    ['AddLots', 'Addlots2', 'New_AddLots'].every(
      (k) => Object.hasOwn(a, k) && !clean(a[k]),
    ) &&
    Object.hasOwn(a, 'SR1ACode') &&
    ['', '00', '07'].includes(clean(a.SR1ACode)) &&
    ['', 'A', 'F', 'Q'].includes(clean(a.SalesCode))
  )
    sale.purchase_price_amount = a.SoldPrice
  return sale
}
// Count only the exact deed on this layer. Never retrieve another parcel.
function coverage(a) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        "DeedBkNum='" + a.DeedBkNum + "' AND DeedBkPg='" + a.DeedBkPg + "'",
      ],
      returnCountOnly: ['true'],
      f: ['json'],
    },
  }
}
function checkCoverage(result, sale) {
  ensure(
    !result.error &&
      !result.exceededTransferLimit &&
      Number.isSafeInteger(result.count) &&
      result.count > 0,
    'Invalid deed coverage',
  )
  if (result.count !== 1) delete sale.purchase_price_amount
}
async function mapPreparedRecord({
  input,
  readCapture,

  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  function check(name, expected) {
    const req = caps.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString || {},
      wanted = expected.multiValueQueryString || {}
    ensure(
      req?.url === expected.url &&
        req.method === 'GET' &&
        Object.keys(q).length === Object.keys(wanted).length &&
        Object.keys(wanted).every(
          (k) => JSON.stringify(q[k]) === JSON.stringify(wanted[k]),
        ),
      'Wrong source request ' + name,
    )
  }
  async function emit(type, value, sources, key = type) {
    await writeJson(key, value)
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + source,
      )
    if (!['property', 'deed'].includes(type))
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }

  const id =
    caps[0]?.request.multiValueQueryString?.where?.[0]?.match(
      /^PAMS_PIN='([^']+)'$/,
    )?.[1]
  check('parcel', query(id))
  const expectedUrl =
    url +
    '?where=PAMS_PIN%3D%27' +
    id +
    '%27&outFields=' +
    encodeURIComponent(fields) +
    '&returnGeometry=false&f=json'
  ensure(input.captures.sourceUrl === expectedUrl, 'Conflicting parcel URL')
  const { a, address } = parcel(JSON.parse(await readCapture('parcel')), id)
  const names = ['parcel'],
    origin = ['parcel'],
    cls = a.PropertyClass,
    built = Number(a.YearConst),
    acres = a.CACRES

  const sale = transfer(a)
  const evidence = ['parcel']
  if (sale?.purchase_price_amount) {
    check('coverage', coverage(a))
    checkCoverage(JSON.parse(await readCapture('coverage')), sale)
    evidence.push('coverage')
    names.push('coverage')
  }
  ensure(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (x) => x == null || x === id,
    ),
    'Conflicting parcel input',
  )
  ensure(
    caps.length === names.length &&
      names.every((n) => caps.some((c) => c.name === n)),
    'Missing or duplicate evidence',
  )
  for (const c of caps) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
  }
  const property = {
    parcel_identifier: id,
    property_type:
      address.unit_identifier &&
      (clean(a.LandDesc) === 'CONDO' || /^C/.test(parts(id).qual))
        ? 'Unit'
        : 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(a.LandDesc) === 'CONDO')
    property.ownership_estate_type = 'Condominium'
  if (cls === '15C') property.property_usage_type = 'GovernmentProperty'
  if (cls === '2') property.property_usage_type = 'Residential'
  if (cls === '1') property.build_status = 'VacantLand'
  if (cls === '4A') property.property_usage_type = 'Commercial'
  if (cls === '4B') property.property_usage_type = 'Industrial'
  if (built) {
    ensure(
      Number.isInteger(built) && built >= 1600 && built <= 2099,
      'Invalid construction year',
    )
    property.property_structure_built_year = built
    if (cls === '2') property.build_status = 'Improved'
  }
  const location = {
    township: null,
    range: null,
    section: null,
    block: parts(id).block,
    lot: parts(id).lot,
  }

  ensure(Number.isFinite(built), 'Invalid build year')
  if (clean(a.Zoning)) property.zoning = clean(a.Zoning)
  if (/^\d+$/.test(a.NumDwell) && +a.NumDwell > 0 && !Number(a.NumCDwell))
    property.number_of_units = Number(a.NumDwell)
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Essex parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  // Calculated GIS acres describe the polygon. Do not assign shared land to a condo unit.
  if (acres != null)
    ensure(Number.isFinite(acres) && acres >= 0, 'Invalid parcel acreage')
  const landAcres = property.property_type === 'Unit' ? null : acres
  if (landAcres) {
    await emit(
      'lot',
      {
        lot_size_acre: landAcres,
        lot_area_sqft: null,
        lot_type:
          landAcres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
      },
      origin,
    )
  }

  if (sale) {
    await emit('sales_history', sale, evidence)
    await emit('deed', { book: a.DeedBkNum, page: a.DeedBkPg }, origin)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
