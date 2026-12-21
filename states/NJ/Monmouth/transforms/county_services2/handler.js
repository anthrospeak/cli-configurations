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

// NJ Office of Information Technology, Office of GIS (NJOGIS). MOD-IV parcel composite, not survey data.
const url =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0/query'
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
    'Expected one complete NJOGIS feature',
  )
  const { attributes: a, centroid } = data.features[0]
  ensure(
    typeof a.PROP_LOC === 'string' &&
      typeof a.MUN_NAME === 'string' &&
      a.COUNTY === 'MONMOUTH' &&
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
        "COUNTY='MONMOUTH' AND DEED_BOOK IN " +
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
function transfer(a) {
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
  // MOD-IV stores only YYMMDD. Use the 100-year window ending in the parcel publication year.
  const year = new Date(a.PCL_PBDATE).getUTCFullYear()
  ensure(
    Number.isSafeInteger(a.PCL_PBDATE) &&
      a.PCL_PBDATE > 0 &&
      year >= 2000 &&
      year < 2100,
    'Missing parcel publication year',
  )
  const sale = {
    ownership_transfer_date: date(
      (+m[1] <= year % 100 ? 2000 : 1900) + Number(m[1]),
      m[2],
      m[3],
    ),
  }
  ensure(
    a.SALE_PRICE == null ||
      (Number.isSafeInteger(a.SALE_PRICE) && a.SALE_PRICE >= 0),
    'Invalid MOD-IV price',
  )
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
  // The MOD-IV release identifies the annual net tax. Monmouth's valuation
  // fields have no parcel-level assessment year. Keep them in the capture only.
  ensure(amount != null, 'Missing annual tax')
  const row = {
    tax_year: year,
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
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

  const id = caps[0]?.request.multiValueQueryString?.where?.[0]?.match(
    /^COUNTY='MONMOUTH' AND PAMS_PIN='([^']+)'$/,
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
  check('roll', metadata)
  const tax = assessment(await readCapture('roll'), a)
  const names = ['parcel', 'roll'],
    origin = ['parcel'],
    cls = a.PROP_CLASS,
    built = a.YR_CONSTR,
    acres = a.CALC_ACRE,
    dimensions = a.LAND_DESC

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

  if (cls === '2' && Number.isInteger(a.DWELL) && a.DWELL > 0 && !a.COMM_DWELL)
    property.number_of_units = a.DWELL
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Monmouth parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  const listed = clean(dimensions).match(/^([0-9.]+)\s*AC(?:RES?)?$/i)
  if (listed && acres)
    ensure(Math.abs(+listed[1] - acres) <= 0.0001, 'Conflicting acreage')
  const size = clean(dimensions)
    .replace(/\s/g, '')
    .match(/^([1-9]\d{0,4})X([1-9]\d{0,4})$/i)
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
    await emit('deed', { book: a.DEED_BOOK, page: a.DEED_PAGE }, origin)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  await emit('tax', tax, ['parcel', 'roll'])
  const description = clean(a.BLDG_DESC)
  const stories =
    description.match(/^([1-9])S(?:\+?A)?\s*NB(?: FR)?$/) ||
    description.match(/^([1-9]) 1\/2 NB(?: FR)?$/) ||
    description.match(
      /^([1-9](?:\.5)?)S(?:F|S|B|CB|AL|W)?(?:[ /]?(?:\d(?:A|U)?G|G\d))?$/,
    )
  if (stories) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.number_of_stories =
      +stories[1] + (description.includes(' 1/2') ? 0.5 : 0)
    if (/^\d(?:\.5)?SS(?:[ /]?(?:\d(?:A|U)?G|G\d))?$/.test(a.BLDG_DESC))
      structure.exterior_wall_material_primary = 'Stucco'
    await emit('structure', structure, origin)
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
