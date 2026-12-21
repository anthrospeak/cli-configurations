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
      /^12(?:0[1-9]|1\d|2[0-5])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Middlesex PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  ensure(
    !/^(STREET|ROAD|AVENUE|ST|AVE|RD|DR|DRIVE|N A|NO DATA|NOT KNOWN|NO LOCATION)$/.test(
      match[2],
    ),
    'Incomplete street',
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
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|UNK|REDACTED|0+)$/.test(unit?.[1] || ''),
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
    county_name: 'Middlesex',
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

// Middlesex County Office of Information Technology, Civil Solutions and NJOGIS.
// Use the county parcel and its MOD-IV fields. Exclude owner, mailing and editor details.
const url =
  'https://services.arcgis.com/BnY3izA2Kwu6jVHq/arcgis/rest/services/Middlesex_County_NJ_Parcel_data/FeatureServer/0/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    outFields: [
      'OBJECTID,PAMS_PIN,MUN,BLOCK,LOT,QCODE,LASTUPDATE,MUNICIPALITY,MAPSHEET,PCODE,NOTES,HBLOCK,HLOT,SOURCETYPE,SOURCEYEAR,HNUM,HADD,UNIQUEID,CtyDstNo,BlockNo,LotNo,QualCode,PropLoc,PropClass,LandDesc,OldBlockNo,OldLotNo,OldQualCode,AddLots,AddLots2,LastUpdate_M4,SalesDate,DeedBook,DeedPage,SalePrice,SpTaxCode,SpTaxCode2,SpTaxCode3,SpTaxCode4,Acreage,YearBuilt,SFLA,MODIVDate,MunLabel,StreetName,CREATDAT,CIVSOL_LASTUPDATE,NetValue,GlobalID,LeadLot,Shape__Area,Shape__Length',
    ],
    returnGeometry: ['false'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one complete Middlesex County feature',
  )
  const { attributes: a, centroid } = data.features[0]

  function padded(value) {
    const pieces = value.match(/^(\d{1,5})(?:\.(\d{1,4}))?$/)
    ensure(pieces, 'Unsupported local parcel key')
    return pieces[1].padStart(5, '0') + (pieces[2] || '').padEnd(4, '0')
  }
  ensure(
    a.PAMS_PIN === id &&
      a.MUN === district &&
      a.CtyDstNo === district &&
      a.BLOCK === block &&
      a.BlockNo === block &&
      a.LOT === lot &&
      a.LotNo === lot &&
      clean(a.QCODE) === qual &&
      clean(a.QualCode) === qual &&
      a.LeadLot === id.split('_').join('-') &&
      a.UNIQUEID ===
        [district, padded(block), padded(lot), qual || '00000'].join('-'),
    'Inconsistent Middlesex parcel keys',
  )
  ensure(
    typeof a.PropLoc === 'string' &&
      typeof a.MUNICIPALITY === 'string' &&
      typeof a.HNUM === 'string' &&
      typeof a.HADD === 'string' &&
      clean(a.HNUM) &&
      clean(a.HADD),
    'Missing county street evidence',
  )
  ensure(
    data.spatialReference?.wkid === 4326 &&
      Number.isFinite(centroid?.x) &&
      Number.isFinite(centroid.y) &&
      centroid.x > -74.7 &&
      centroid.x < -74.15 &&
      centroid.y > 40.2 &&
      centroid.y < 40.65,
    'Invalid Middlesex centroid',
  )
  // Validate the district label, without using it to fill a missing city or address.
  const districts = {
    1201: 'CARTERET BORO',
    1202: 'CRANBURY TWP',
    1203: 'DUNELLEN BORO',
    1204: 'EAST BRUNSWICK TWP',
    1205: 'EDISON TWP',
    1206: 'HELMETTA BORO',
    1207: 'HIGHLAND PARK BORO',
    1208: 'JAMESBURG BORO',
    1209: 'METUCHEN BORO',
    1210: 'MIDDLESEX BORO',
    1211: 'MILLTOWN BORO',
    1212: 'MONROE TWP',
    1213: 'NEW BRUNSWICK CITY',
    1214: 'NORTH BRUNSWICK TWP',
    1215: 'OLD BRIDGE TWP',
    1216: 'PERTH AMBOY CITY',
    1217: 'PISCATAWAY TWP',
    1218: 'PLAINSBORO TWP',
    1219: 'SAYREVILLE BORO',
    1220: 'SOUTH AMBOY CITY',
    1221: 'SOUTH BRUNSWICK TWP',
    1222: 'SOUTH PLAINFIELD BORO',
    1223: 'SOUTH RIVER BORO',
    1224: 'SPOTSWOOD BORO',
    1225: 'WOODBRIDGE TWP',
  }
  ensure(
    districts[district] === clean(a.MUNICIPALITY),
    'Inconsistent Middlesex municipality',
  )
  const address = site(a.PropLoc, clean(a.MUNICIPALITY))
  const split = site(a.HNUM + ' ' + a.HADD, clean(a.MUNICIPALITY))
  ensure(
    address.street_number === clean(a.HNUM) &&
      JSON.stringify(split) === JSON.stringify(address),
    'Conflicting property addresses or units',
  )
  if (clean(a.YearBuilt))
    ensure(/^\d{4}$/.test(a.YearBuilt), 'Invalid year built')
  return { a, address, coords: { latitude: centroid.y, longitude: centroid.x } }
}

function date(y, m, d) {
  const value = y + '-' + m + '-' + d
  ensure(
    /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value &&
      !['1900-01-01', '1970-01-01'].includes(value),
    'Invalid or sentinel deed date',
  )
  return value
}

// The same recorded reference can be stored with or without leading zeros.
// Count features only, never pull another parcel's facts. Preserve the original strings for output.
function coverage(a) {
  const variants = (value) => {
    const plain = /^\d+$/.test(value) ? value.replace(/^0+/, '') : value
    const forms = [plain]
    if (/^\d+$/.test(plain)) {
      for (let n = plain.length + 1; n <= 5; n++)
        forms.push(plain.padStart(n, '0'))
    }
    return '(' + forms.map((v) => "'" + v + "'").join(',') + ')'
  }
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        'DeedBook IN ' +
          variants(a.DeedBook) +
          ' AND DeedPage IN ' +
          variants(a.DeedPage),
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
function transfer(a) {
  if (!a.SalesDate && !a.SalePrice && !a.DeedBook && !a.DeedPage) return null
  const m =
    typeof a.SalesDate === 'string' &&
    /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(a.SalesDate)
  ensure(
    m &&
      [a.DeedBook, a.DeedPage].every(
        (v) =>
          typeof v === 'string' && /^[0-9A-Z]+$/.test(v) && !/^0+$/.test(v),
      ),
    'Missing or incomplete county deed',
  )
  const recorded = date(m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0'))
  ensure(
    Number.isSafeInteger(a.MODIVDate) &&
      Date.parse(recorded) <= a.MODIVDate &&
      recorded > '1900-01-01',
    'Conflicting deed date',
  )
  const sale = { ownership_transfer_date: recorded }
  ensure(
    a.SalePrice == null ||
      (Number.isSafeInteger(a.SalePrice) && a.SalePrice >= 0),
    'Invalid reported sale price',
  )
  if (
    a.SalePrice > 1 &&
    ['AddLots', 'AddLots2'].every((k) => Object.hasOwn(a, k) && !clean(a[k]))
  )
    sale.purchase_price_amount = a.SalePrice
  return sale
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
  const request = query(id)
  const queryString = Object.entries(request.multiValueQueryString)
    .map(
      ([key, [value]]) =>
        key +
        '=' +
        encodeURIComponent(value).replace(/'/g, '%27').replace(/%20/g, '+'),
    )
    .join('&')
  ensure(
    input.captures.sourceUrl === url + '?' + queryString,
    'Conflicting source URL',
  )
  const { a, address, coords } = parcel(
    JSON.parse(await readCapture('parcel')),
    id,
  )
  const names = ['parcel'],
    origin = ['parcel'],
    cls = a.PropClass,
    built = Number(a.YearBuilt),
    acres = a.Acreage,
    dimensions = a.LandDesc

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
      address.unit_identifier && /^C/.test(parts(id).qual)
        ? 'Unit'
        : 'LandParcel',
    property_legal_description_text: null,
  }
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
    ...coords,
  }

  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Middlesex parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  const listed = clean(dimensions).match(/^([0-9.]+)\s*AC(?:RES?)?$/i)
  if (listed && acres)
    ensure(Math.abs(+listed[1] - acres) <= 0.0001, 'Conflicting acreage')
  const size = dimensions?.match(/^([1-9]\d{0,4})X([1-9]\d{0,4})$/i)
  const area = size ? +size[1] * +size[2] : null
  const landAcres = acres || (listed ? +listed[1] : area / 43560)
  if (landAcres) {
    if (area && acres)
      ensure(Math.abs(area / 43560 - acres) <= 0.0001, 'Lot area conflict')
    ensure(Number.isFinite(landAcres) && landAcres > 0, 'Invalid acreage')
    await emit(
      'lot',
      {
        lot_size_acre: landAcres,
        lot_area_sqft: area,
        lot_type:
          landAcres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: size ? +size[1] : null,
        lot_width_feet: size ? +size[2] : null,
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
    await emit('deed', { book: a.DeedBook, page: a.DeedPage }, origin)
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
