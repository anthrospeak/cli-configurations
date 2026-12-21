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
      /^13(?:0[1-9]|[1-4][0-9]|5[0-3])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Monmouth PAMS PIN',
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
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|N A|NA|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
    county_name: 'Monmouth',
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

// Rutgers University, Center for Urban Policy Research. Reject dissolved parcels.
// NJ Office of Information Technology, Office of GIS (NJOGIS). MOD-IV parcel composite, not survey data.
const url =
  'https://services1.arcgis.com/ze0XBzU1FXj94DJq/arcgis/rest/services/RU_Cnty_PM4_gdb/FeatureServer/0/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["COUNTY='MONMOUTH' AND PAMS_PIN='" + id + "'"],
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
    'Expected one complete Rutgers Monmouth feature',
  )
  const { attributes: a, centroid } = data.features[0]
  ensure(
    typeof a.PROP_LOC === 'string' &&
      typeof a.MUN_NAME === 'string' &&
      a.COUNTY === 'MONMOUTH' &&
      a.Cnty_Cd === '13' &&
      a.Cnty_Cln === 'Monmouth' &&
      a.Prcl_Cnt === 1 &&
      a.PAMS_PIN_Old === id &&
      a.PAMS_PIN === id &&
      a.GIS_PIN === id &&
      a.PIN_NODUP === id &&
      a.PCL_MUN === district &&
      a.CD_CODE === district &&
      a.PCLBLOCK === block &&
      a.PCLLOT === lot &&
      clean(a.PCLQCODE) === qual,
    'Inconsistent MOD-IV join',
  )
  ensure(
    data.spatialReference?.wkid === 4326 &&
      Number.isFinite(centroid?.x) &&
      Number.isFinite(centroid.y) &&
      centroid.x > -74.65 &&
      centroid.x < -73.87 &&
      centroid.y > 40.07 &&
      centroid.y < 40.52,
    'Invalid Monmouth centroid',
  )
  // Validate the district label, without using it to fill a missing city or address.
  const districts = {
    1301: 'ABERDEEN TWP',
    1302: 'ALLENHURST BORO',
    1303: 'ALLENTOWN BORO',
    1304: 'ASBURY PARK CITY',
    1305: 'ATLANTIC HIGHLANDS BORO',
    1306: 'AVON BY THE SEA BORO',
    1307: 'BELMAR BORO',
    1308: 'BRADLEY BEACH BORO',
    1309: 'BRIELLE BORO',
    1310: 'COLTS NECK TOWNSHIP',
    1311: 'DEAL BORO',
    1312: 'EATONTOWN BORO',
    1313: 'ENGLISHTOWN BORO',
    1314: 'FAIR HAVEN BORO',
    1315: 'FARMINGDALE BORO',
    1316: 'FREEHOLD BORO',
    1317: 'FREEHOLD TWP',
    1318: 'HAZLET TWP',
    1319: 'HIGHLANDS BORO',
    1320: 'HOLMDEL TWP',
    1321: 'HOWELL TWP',
    1322: 'INTERLAKEN BORO',
    1323: 'KEANSBURG BORO',
    1324: 'KEYPORT BORO',
    1325: 'LITTLE SILVER BORO',
    1326: 'LOCH ARBOUR VILLAGE',
    1327: 'LONG BRANCH CITY',
    1328: 'MANALAPAN TWP',
    1329: 'MANASQUAN BORO',
    1330: 'MARLBORO TWP',
    1331: 'MATAWAN BORO',
    1332: 'MIDDLETOWN TWP',
    1333: 'MILLSTONE TWP',
    1334: 'MONMOUTH BEACH BORO',
    1335: 'NEPTUNE TWP',
    1336: 'NEPTUNE CITY BORO',
    1337: 'OCEAN TWP',
    1338: 'OCEANPORT BORO',
    1339: 'RED BANK BORO',
    1340: 'ROOSEVELT BORO',
    1341: 'RUMSON BORO',
    1342: 'SEA BRIGHT BORO',
    1343: 'SEA GIRT BORO',
    1344: 'SHREWSBURY BORO',
    1345: 'SHREWSBURY TWP',
    1346: 'LAKE COMO BORO',
    1347: 'SPRING LAKE BORO',
    1348: 'SPRING LAKE HEIGHTS BOR',
    1349: 'TINTON FALLS BORO',
    1350: 'UNION BEACH BORO',
    1351: 'UPPER FREEHOLD TWP',
    1352: 'WALL TWP',
    1353: 'WEST LONG BRANCH BORO',
  }
  ensure(
    districts[district] === clean(a.MUN_NAME),
    'Inconsistent Monmouth municipality',
  )
  const address = site(a.PROP_LOC, clean(a.MUN_NAME))
  return { a, address, coords: { latitude: centroid.y, longitude: centroid.x } }
}

// The MOD-IV interval describes the tax roll. The parcel update date does not.
const metadata = { method: 'GET', url: url.replace(/query$/, 'metadata') }
function assessment(xml, a) {
  const roll = xml.match(
    /<idPurp>NJ Office of GIS's (20\d\d) Parcel MOD-IV Composite of New Jersey, edited for inundation analysis.<\/idPurp>/,
  )
  ensure(
    roll &&
      xml.includes(
        '<resTitle>RU_Parcel_MOD4_' + roll[1].slice(2) + '</resTitle>',
      ) &&
      xml.includes('<attrlabl>Tax_' + roll[1] + '</attrlabl>') &&
      Object.hasOwn(a, 'Tax_' + roll[1]),
    'Unidentified Rutgers MOD-IV release',
  )
  const year = +roll[1]
  // Use the original MOD-IV fields. Tax_YYYY and *_EV are modeled estimates.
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
  assessment((await get('roll', metadata)).text(), a)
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
