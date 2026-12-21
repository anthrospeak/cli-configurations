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
      /^04(?:0[1-9]|1\d|2[0-8]|3[0-7])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Camden PAMS PIN',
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
      !/\b(?:UNKNOWN|UNK|TBD|NOT PROVIDED|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|0+)$/.test(unit?.[1] || ''),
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
    county_name: 'Camden',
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

// Camden County myiDV public parcel query, Civil Solutions. Omit owner and mailing fields.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/CamdenCounty_IDV/MapServer/3/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["M4_PAMSPIN='" + id + "'"],
    outFields: [
      'Parcel_MUNICIPALITY,Parcel_MUN,Parcel_BLOCK,Parcel_LOT,Parcel_QCODE,M4_ParcelAddress,M4_PropertyClass,M4_BldgDesc,M4_YearConst,M4_BuildingSqft,M4_LandDesc,M4_Acreage,M4_AddLots,M4_Addlots2,M4_TaxMap,M4_Zoning,M4_LandVal,M4_ImpVal,M4_ExAmt1,M4_ExAmt2,M4_ExAmt3,M4_ExAmt4,M4_NetTaxVal,DateSales,M4_DeedBkNum,M4_DeedBkPg,M4_SalesPrice,M4_SalesAssmt,M4_PropUseCode,M4_SR1ACode,Parcel_STATUS,M4_LEADLOT,Parcel_UNIQUEID,M4_PAMSPIN',
    ],
    returnGeometry: ['false'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Camden parcel',
  )
  const a = data.features[0].attributes
  ensure(
    a.M4_PAMSPIN === id &&
      a.Parcel_MUN === district &&
      a.Parcel_BLOCK === block &&
      a.Parcel_LOT === lot &&
      (!clean(a.Parcel_QCODE) || a.Parcel_QCODE === qual) &&
      a.M4_LEADLOT === id.split('_').join('-') &&
      a.Parcel_UNIQUEID?.startsWith(district + '-') &&
      a.Parcel_UNIQUEID.endsWith('-' + (qual || '00000')),
    'Parcel identifiers disagree',
  )
  ensure(
    typeof a.M4_ParcelAddress === 'string' &&
      typeof a.Parcel_MUNICIPALITY === 'string',
    'Missing property address',
  )
  const address = site(a.M4_ParcelAddress, clean(a.Parcel_MUNICIPALITY))
  return { a, address }
}
function transfer(a) {
  const raw = a.M4_SalesPrice
  ensure(
    raw == null || /^\$(?:\d{1,3}(?:,\d{3})*|\d+)$/.test(raw),
    'Invalid sales price',
  )
  const price = Number(clean(raw).replace(/[$,]/g, ''))
  if (
    a.DateSales == null &&
    !price &&
    !clean(a.M4_DeedBkNum) &&
    /^0*$/.test(clean(a.M4_DeedBkPg))
  )
    return null
  ensure(
    [a.M4_DeedBkNum, a.M4_DeedBkPg].every(
      (v) => typeof v === 'string' && /^[A-Z0-9]+$/.test(v) && !/^0+$/.test(v),
    ),
    'Invalid deed reference',
  )
  ensure(
    Number.isSafeInteger(a.DateSales) &&
      a.DateSales % 86400000 === 0 &&
      a.DateSales <= a.Parcel_STATUS,
    'Invalid sale date',
  )
  const date = new Date(a.DateSales).toISOString().slice(0, 10)
  ensure(date > '1900-01-01' && date !== '1970-01-01', 'Sentinel sale date')
  const sale = { ownership_transfer_date: date }
  if (
    price > 1 &&
    Number.isSafeInteger(price) &&
    ['M4_AddLots', 'M4_Addlots2', 'M4_SR1ACode'].every(
      (k) => Object.hasOwn(a, k) && !clean(a[k]),
    )
  )
    sale.purchase_price_amount = price
  return sale
}
function coverage(a) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        "M4_DeedBkNum='" +
          a.M4_DeedBkNum +
          "' AND M4_DeedBkPg='" +
          a.M4_DeedBkPg +
          "'",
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
async function acquireParcel({ input, params, tools }) {
  ensure(
    input &&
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
