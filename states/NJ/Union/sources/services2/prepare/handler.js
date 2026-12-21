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
      /^20(?:0[1-9]|1\d|2[01])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Union PAMS PIN',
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
      !/\b(?:UNKNOWN|WITHHELD|NOT AVAILABLE|NO LOCATION|PLACEHOLDER|UNSPECIFIED|UNLISTED|UNLOCATED|UNK|TBD|NOT PROVIDED|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
      !/^(?:UNKNOWN|UNK|WITHHELD|REDACTED|NULL|TBD|NA|NONE|0+|-+)$/.test(
        unit?.[1] || '',
      ),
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
    county_name: 'Union',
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

// NJ Office of Information Technology, Office of GIS (NJOGIS). MOD-IV parcel composite, not survey data.
const url =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["COUNTY='UNION' AND PAMS_PIN='" + id + "'"],
    outFields: ['*'],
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
    'Expected one complete NJOGIS feature',
  )
  const { attributes: a, centroid } = data.features[0]
  ensure(
    typeof a.PROP_LOC === 'string' &&
      typeof a.MUN_NAME === 'string' &&
      a.COUNTY === 'UNION' &&
      a.PAMS_PIN === id &&
      a.GIS_PIN === id &&
      a.PIN_NODUP === id &&
      a.PCL_MUN === district &&
      a.CD_CODE === district &&
      a.PCLBLOCK === block &&
      a.PCLLOT === lot &&
      Object.hasOwn(a, 'PCLQCODE') &&
      clean(a.PCLQCODE) === qual,
    'Inconsistent MOD-IV join',
  )
  ensure(
    data.spatialReference?.wkid === 4326 &&
      Number.isFinite(centroid?.x) &&
      Number.isFinite(centroid.y) &&
      centroid.x > -74.55 &&
      centroid.x < -74.05 &&
      centroid.y > 40.53 &&
      centroid.y < 40.79,
    'Invalid Union centroid',
  )
  const districts = {
    2001: 'BERKELEY HEIGHTS TWP',
    2002: 'CLARK TWP',
    2003: 'CRANFORD TWP',
    2004: 'ELIZABETH CITY',
    2005: 'FANWOOD BORO',
    2006: 'GARWOOD BORO',
    2007: 'HILLSIDE TWP',
    2008: 'KENILWORTH BORO',
    2009: 'LINDEN CITY',
    2010: 'MOUNTAINSIDE BORO',
    2011: 'NEW PROVIDENCE BORO',
    2012: 'PLAINFIELD CITY',
    2013: 'RAHWAY CITY',
    2014: 'ROSELLE BORO',
    2015: 'ROSELLE PARK BORO',
    2016: 'SCOTCH PLAINS TWP',
    2017: 'SPRINGFIELD TWP',
    2018: 'SUMMIT CITY',
    2019: 'UNION TWP',
    2020: 'WESTFIELD TOWN',
    2021: 'WINFIELD TWP',
  }
  ensure(districts[district] === clean(a.MUN_NAME), 'Conflicting district')
  const address = site(a.PROP_LOC, clean(a.MUN_NAME))
  ensure(
    clean(a.LAND_DESC) !== 'CONDO' || address.unit_identifier,
    'Missing condo unit',
  )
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

// Count only the exact deed on this layer. Never retrieve another parcel.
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
        "COUNTY='UNION' AND DEED_BOOK IN " +
          variants(a.DEED_BOOK) +
          ' AND DEED_PAGE IN ' +
          variants(a.DEED_PAGE),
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
function transfer(a, year) {
  if (!a.DEED_DATE && !a.SALE_PRICE) return null
  const m =
    typeof a.DEED_DATE === 'string' && /^(\d\d)(\d\d)(\d\d)$/.exec(a.DEED_DATE)
  ensure(
    m &&
      typeof a.DEED_BOOK === 'string' &&
      /^[0-9A-Z]+$/.test(a.DEED_BOOK) &&
      typeof a.DEED_PAGE === 'string' &&
      /^[0-9A-Z]+$/.test(a.DEED_PAGE) &&
      !/^0+$/.test(a.DEED_BOOK) &&
      !/^0+$/.test(a.DEED_PAGE),
    'Missing or incomplete MOD-IV deed',
  )
  // Resolve YYMMDD within the 100 years ending in this layer’s MOD-IV roll year.
  const sale = {
    ownership_transfer_date: date(
      year - ((year - Number(m[1])) % 100),
      m[2],
      m[3],
    ),
  }
  ensure(
    a.SALE_PRICE == null ||
      (Number.isSafeInteger(a.SALE_PRICE) && a.SALE_PRICE >= 0),
    'Invalid MOD-IV price',
  )
  // A, F and Q describe price verification, not the number of parcels.
  if (
    a.SALE_PRICE > 1 &&
    !clean(a.ADD_LOTS1) &&
    !clean(a.ADD_LOTS2) &&
    Object.hasOwn(a, 'ADD_LOTS1') &&
    Object.hasOwn(a, 'ADD_LOTS2') &&
    ['', 'A', 'F', 'Q'].includes(clean(a.SALES_CODE))
  )
    sale.purchase_price_amount = a.SALE_PRICE
  return sale
}

// The MOD-IV interval describes the tax roll. The parcel update date does not.
const metadata = { method: 'GET', url: url.replace(/query$/, 'metadata') }
function assessment(xml, a) {
  const periods = Array.from(
    xml.matchAll(
      /<dataExt>\s*<exDesc>mod-iv ground condition<\/exDesc>([\s\S]*?)<\/dataExt>/gi,
    ),
  )
  ensure(
    periods.length === 1 &&
      xml.includes(
        '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
      ),
    'Unidentified MOD-IV release',
  )
  const interval = periods[0][1].match(
    /<tmBegin>(20\d\d)-01-01T00:00:00<\/tmBegin>\s*<tmEnd>\1-12-31T00:00:00<\/tmEnd>/,
  )
  const join = Array.from(
    xml.matchAll(
      /join to the MOD-IV data for the (20\d\d) tax year\.[^<]*<\/stepDesc>\s*<stepDateTm>(20\d\d)-/g,
    ),
  ).at(-1)
  ensure(
    interval &&
      join &&
      join[1] === interval[1] &&
      +join[2] === +interval[1] + 1 &&
      xml.includes(
        '<attrdef>LAST YEAR TAX: Net amount of tax for the year prior to the publication year',
      ),
    'Conflicting MOD-IV release years',
  )
  const year = +interval[1]
  const {
    LAND_VAL: land,
    IMPRVT_VAL: building,
    NET_VALUE: net,
    LAST_YR_TX: amount,
  } = a
  ensure(
    [land, building, net].every((x) => Number.isSafeInteger(x) && x >= 0) &&
      net <= land + building,
    'Invalid MOD-IV assessment',
  )
  const row = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: land + building,
    property_taxable_value_amount: net,
    property_exemption_amount: land + building - net,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Class 15 valuations can survive on the exempt list despite no tax due.
  if (/^15/.test(a.PROP_CLASS)) {
    delete row.property_taxable_value_amount
    delete row.property_exemption_amount
  }
  if (amount != null) {
    ensure(
      Number.isFinite(amount) &&
        amount >= 0 &&
        Math.abs(amount * 100 - Math.round(amount * 100)) < 0.00001,
      'Invalid MOD-IV net tax',
    )
    row.yearly_tax_amount = amount
  }
  return row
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
  const tax = assessment((await get('roll', metadata)).text(), a)
  const sale = transfer(a, tax.tax_year)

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
