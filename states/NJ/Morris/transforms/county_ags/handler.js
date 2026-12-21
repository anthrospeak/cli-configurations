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
      /^14(?:0[1-9]|[1-3][0-9])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Morris PAMS PIN',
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
      !/\b(?:UNKNOWN|UNK|TBD|NOT KNOWN|UNLISTED|NO DATA|NOT ON FILE|NO LOCATION|UNSPECIFIED|WITHHELD|NOT AVAILABLE|NOT PROVIDED|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED|UNCONFIRMED|TO BE DETERMINED|PRIVATE ADDRESS)\b|[#&,/]/.test(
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
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|NULL|UNK|VACANT|MISSING|WITHHELD|REDACTED|0+)$/.test(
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
    county_name: 'Morris',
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

// Civil Solutions myiDV Morris parcel layer. Exclude account, personal and owner mailing fields.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/MorrisCo/MapServer/3/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    outFields: [
      'MUN,PAMS_PIN,PAMSPIN,CCDD,UNIQUEID,X_UID,BLOCK,LOT,QUAL,Block_1,Lot_1,Qual_1,LEADLOT,HNUM,HADD,Location,Class,Year_Built,Zone,Lot_Desc,Lot_Size,Bldg_Desc,Style,Sale_Date,Sale_Book,Sale_Page,Sale_Price,Sale_Nu,DateSale,SoldPrice,Additional_Lots,Additional_Lots2,New_AddLots,New_RecordLeadLot,Error,Duplicate,StreetView,OTHER1',
    ],
    returnGeometry: ['false'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Morris parcel',
  )
  const a = data.features[0].attributes
  const districts = {
    1401: 'BOONTON TOWN',
    1402: 'BOONTON TOWNSHIP',
    1403: 'BUTLER BOROUGH',
    1404: 'CHATHAM BOROUGH',
    1405: 'CHATHAM TOWNSHIP',
    1406: 'CHESTER BOROUGH',
    1407: 'CHESTER TOWNSHIP',
    1408: 'DENVILLE TOWNSHIP',
    1409: 'DOVER TOWN',
    1410: 'EAST HANOVER TOWNSHIP',
    1411: 'FLORHAM PARK BOROUGH',
    1412: 'HANOVER TOWNSHIP',
    1413: 'HARDING TOWNSHIP',
    1414: 'JEFFERSON TOWNSHIP',
    1415: 'KINNELON BOROUGH',
    1416: 'LINCOLN PARK BOROUGH',
    1417: 'MADISON BOROUGH',
    1418: 'MENDHAM BOROUGH',
    1419: 'MENDHAM TOWNSHIP',
    1420: 'MINE HILL TOWNSHIP',
    1421: 'MONTVILLE TOWNSHIP',
    1422: 'MORRIS TOWNSHIP',
    1423: 'MORRIS PLAINS BOROUGH',
    1424: 'MORRISTOWN TOWN',
    1425: 'MOUNTAIN LAKES BOROUGH',
    1426: 'MOUNT ARLINGTON BOROUGH',
    1427: 'MOUNT OLIVE TOWNSHIP',
    1428: 'NETCONG BOROUGH',
    1429: 'PARSIPPANY-TROY HILLS TOWNSHIP',
    1430: 'LONG HILL TOWNSHIP',
    1431: 'PEQUANNOCK TOWNSHIP',
    1432: 'RANDOLPH TOWNSHIP',
    1433: 'RIVERDALE BOROUGH',
    1434: 'ROCKAWAY BOROUGH',
    1435: 'ROCKAWAY TOWNSHIP',
    1436: 'ROXBURY TOWNSHIP',
    1437: 'VICTORY GARDENS BOROUGH',
    1438: 'WASHINGTON TOWNSHIP',
    1439: 'WHARTON BOROUGH',
  }

  function key(text) {
    const m = /^(\d{1,5})(?:\.(\d{1,4}))?$/.exec(text)
    ensure(m, 'Invalid parcel component')
    return m[1].padStart(5, '0') + (m[2] || '').padStart(4, '0')
  }
  ensure(
    a.PAMS_PIN === id &&
      a.PAMSPIN === id &&
      a.CCDD === district &&
      a.X_UID === id.replace(/_/g, '-') &&
      a.LEADLOT === a.X_UID &&
      a.UNIQUEID ===
        [district, key(block), key(lot), qual || '00000'].join('-') &&
      a.BLOCK === block &&
      a.Block_1 === block &&
      a.LOT === lot &&
      a.Lot_1 === lot &&
      Object.hasOwn(a, 'QUAL') &&
      Object.hasOwn(a, 'Qual_1') &&
      clean(a.QUAL) === qual &&
      clean(a.Qual_1) === qual &&
      a.Error === 'No',
    'Conflicting parcel identifiers',
  )
  const municipality = clean(a.MUN).toUpperCase()
  ensure(
    municipality === districts[district] &&
      typeof a.Location === 'string' &&
      clean(a.Location) === clean(a.HNUM + ' ' + a.HADD) &&
      clean(a.HADD),
    'Conflicting situs',
  )
  const address = site(a.Location, municipality)
  ensure(
    address.street_number === clean(a.HNUM) &&
      (!/^C\d/.test(qual) || address.unit_identifier),
    'Unverified street or unit',
  )
  // The layer includes its own site-specific StreetView destination. Never visit the link.
  if (clean(a.StreetView)) {
    const target = decodeURIComponent(a.StreetView.replace(/\+/g, ' ')).match(
      /^https:\/\/www\.google\.com\/maps\/place\/([^,]+),\s*([A-Za-z .'-]+),\s*NJ (0[78]\d{3})$/,
    )
    if (target) {
      const city = clean(target[2]).toUpperCase()
      ensure(
        clean(target[1]).toUpperCase() === clean(a.Location).toUpperCase() &&
          !/^(NA|N A|UNKNOWN|NONE|TBD|NULL|REDACTED|UNAVAILABLE|UNASSIGNED|NO CITY)$/.test(
            city,
          ),
        'Conflicting map destination',
      )
      address.city_name = city
      address.postal_code = target[3]
    }
  }
  return { a, address }
}
function transfer(a) {
  if (
    !a.DateSale &&
    !a.SoldPrice &&
    !Number(a.Sale_Price) &&
    !clean(a.Sale_Book) &&
    !clean(a.Sale_Page)
  )
    return null
  ensure(
    [a.Sale_Book, a.Sale_Page].every(
      (v) => typeof v === 'string' && /^\d+$/.test(v) && !/^0+$/.test(v),
    ),
    'Invalid book or page',
  )
  ensure(
    Number.isSafeInteger(a.DateSale) && a.DateSale % 86400000 === 0,
    'Invalid sale time',
  )
  const date = new Date(a.DateSale).toISOString().slice(0, 10)
  ensure(
    date > '1900-01-01' &&
      date !== '1970-01-01' &&
      date < '2100-01-01' &&
      a.Sale_Date ===
        date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(2, 4),
    'Conflicting deed dates',
  )
  if (clean(a.OTHER1)) {
    const m = a.OTHER1.match(/[?&]book=(\d+)&page=(\d+)$/i)
    ensure(
      m && +m[1] === +a.Sale_Book && +m[2] === +a.Sale_Page,
      'Conflicting deed link',
    )
  }
  const sale = { ownership_transfer_date: date }
  if (a.Sale_Price == null && a.SoldPrice == null) return sale
  ensure(
    /^\d+$/.test(a.Sale_Price) &&
      Number.isSafeInteger(a.SoldPrice) &&
      a.SoldPrice === +a.Sale_Price,
    'Conflicting prices',
  )
  // NJ nonusable code 16 covers more than one assessment district.
  if (
    a.SoldPrice > 1 &&
    a.Duplicate === 'No' &&
    Object.hasOwn(a, 'Sale_Nu') &&
    ['', '00', '07', '10'].includes(clean(a.Sale_Nu)) &&
    [
      'Additional_Lots',
      'Additional_Lots2',
      'New_AddLots',
      'New_RecordLeadLot',
    ].every((k) => Object.hasOwn(a, k) && !clean(a[k]))
  )
    sale.purchase_price_amount = a.SoldPrice
  return sale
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
        'Sale_Book IN ' +
          variants(a.Sale_Book) +
          ' AND Sale_Page IN ' +
          variants(a.Sale_Page),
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

  const { a, address } = parcel(JSON.parse(await readCapture('parcel')), id)
  const names = ['parcel'],
    origin = ['parcel'],
    cls = a.Class,
    built = Number(a.Year_Built)
  const dimensions = clean(a.Lot_Desc)
  const acres = Number(a.Lot_Size)
  ensure(
    !clean(a.Year_Built) || Number.isInteger(built),
    'Invalid construction date',
  )
  ensure(
    !clean(a.Lot_Size) || (Number.isFinite(acres) && acres >= 0),
    'Invalid lot size',
  )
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
    latitude: null,
    longitude: null,
  }

  if (clean(a.Zone)) property.zoning = clean(a.Zone)
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Morris parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  const listed = clean(dimensions).match(/^([0-9.]+)\s*AC(?:RES?)?$/i)
  if (listed && acres)
    ensure(Math.abs(+listed[1] - acres) <= 0.00051, 'Conflicting acreage')
  const size = dimensions?.match(/^([1-9]\d{0,4})X([1-9]\d{0,4})$/i)
  const area = size ? +size[1] * +size[2] : null
  const landAcres = acres || (listed ? +listed[1] : area / 43560)
  if (landAcres) {
    if (area && acres)
      ensure(Math.abs(area / 43560 - acres) <= 0.00051, 'Lot area conflict')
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
    await emit('deed', { book: a.Sale_Book, page: a.Sale_Page }, origin)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }

  // NJ Division of Taxation MOD-IV building codes, including hyphenated descriptions.
  const stories = clean(a.Bldg_Desc).match(
    /^([1-9](?:\.5)?)S(AL|CB|RC|SS|ST|B|F|M|S|W)?(?:-?([A-Z23]))?(?:[- /]?(?:\d(?:A|U|B)?G|G\d))*(?: POOL)?$/,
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
    structure.number_of_stories = +stories[1]
    const walls = {
      S: 'Stucco',
      AL: 'Metal Siding',
      B: 'Brick',
      CB: 'Concrete Block',
    }
    const styles = {
      L: 'Colonial',
      D: 'Colonial',
      E: 'Tudor',
      R: 'Ranch',
      Z: 'Ranch',
    }
    structure.exterior_wall_material_primary = walls[stories[2]] ?? null
    structure.architectural_style_type = styles[stories[3]] ?? null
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
