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
async function acquireParcel({ input, params, tools }) {
  ensure(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  const id = input.parcel_id
  parts(id)
  async function get(name, request) {
    const r = await tools.http.request(request)
    ensure(r.status === 200, name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }

  const { a } = parcel((await get('parcel', query(id))).json(), id)
  const sale = transfer(a)

  if (sale?.purchase_price_amount)
    checkCoverage((await get('coverage', coverage(a))).json(), sale)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
