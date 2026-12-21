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
      /^18(?:0[1-9]|1\d|2[01])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Somerset County PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|APARTMENT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|NOT KNOWN|UNLISTED|NO LOCATION|NOT ON FILE|NOT LISTED|UNSPECIFIED|UNIDENTIFIED|TEMPORARY|TEST|N A|NA|WITHHELD|NO SITUS|NO HOUSE NUMBER|NO PROPERTY LOCATION|NOT APPLICABLE|NOT DISCLOSED|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|ADDRESS PENDING|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|APARTMENT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
      (/[A-Z]/.test(name) || (end && /^[1-9]\d*$/.test(name))) &&
      !/^(?:E|W|N|S|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST)$/.test(name) &&
      !Object.hasOwn(suffix, name) &&
      !/\b(?:ST|AVE|RD|BLVD|DR|CT|LN|WAY)\s+\d/.test(name) &&
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|UNK|REDACTED|UNASSIGNED|TBA|MISSING|UNDEFINED|0+|-+)$/.test(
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
    county_name: 'Somerset',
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

// Civil Solutions myiDV, Somerset County parcel layer. No owner, account or mailing fields.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/SomersetCo/MapServer/3/query'
const fields =
  'MUN,BLOCK,LOT,QUAL,PAMS_PIN,PAMSPIN,HNUM,HADD,X_UID,UNIQUEID,LEADLOT,Block_1,Lot_1,Qualifier,PropertyClass,ParcelAddress,BldgDesc,LandDesc,Acreage,AddLots,New_AddLots,New_RecordLeadLot,Addlots2,Zoning,DeedBkNum,DeedBkPg,SalesCode,SalesDate,SalesPrice,SR1ACode,NumDwell,NumCDwell,YearConst,BuildingSqft,BLOCKTRIM,LOTTRIM,QUALTRIM,Error,Duplicate,SoldPrice,DateSale,LastUpdate,StreetView,OTHER1'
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
    'Expected a single Somerset parcel',
  )
  const a = data.features[0].attributes
  const towns = {
    1801: 'BEDMINSTER TOWNSHIP',
    1802: 'BERNARDS TOWNSHIP',
    1803: 'BERNARDSVILLE BOROUGH',
    1804: 'BOUND BROOK BOROUGH',
    1805: 'BRANCHBURG TOWNSHIP',
    1806: 'BRIDGEWATER TOWNSHIP',
    1807: 'FAR HILLS BOROUGH',
    1808: 'FRANKLIN TOWNSHIP',
    1809: 'GREEN BROOK TOWNSHIP',
    1810: 'HILLSBOROUGH TOWNSHIP',
    1811: 'MANVILLE BOROUGH',
    1812: 'MILLSTONE BOROUGH',
    1813: 'MONTGOMERY TOWNSHIP',
    1814: 'NORTH PLAINFIELD BOROUGH',
    1815: 'PEAPACK-GLADSTONE BOROUGH',
    1816: 'RARITAN BOROUGH',
    1817: 'ROCKY HILL BOROUGH',
    1818: 'SOMERVILLE BOROUGH',
    1819: 'SOUTH BOUND BROOK BOROUGH',
    1820: 'WARREN TOWNSHIP',
    1821: 'WATCHUNG BOROUGH',
  }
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
      a.Error === 'No' &&
      a.X_UID === a.LEADLOT &&
      a.BLOCKTRIM === block &&
      a.LOTTRIM === lot &&
      Object.hasOwn(a, 'QUALTRIM') &&
      clean(a.QUALTRIM) === qual &&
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
      clean(a.MUN).toUpperCase() === towns[district] &&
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
      ((clean(a.LandDesc) !== 'CONDO' && !/^C/.test(qual)) ||
        address.unit_identifier),
    'Unverified street number or unit',
  )
  // Only parse the layer's own place address. Do not open the map or deed URL.
  if (clean(a.StreetView)) {
    const target = decodeURIComponent(a.StreetView.replace(/\+/g, ' ')).match(
      /^https:\/\/www\.google\.com\/maps\/place\/([^,]+),\s*([A-Za-z .'-]+),\s*NJ (0[78]\d{3})$/,
    )
    ensure(
      target &&
        clean(target[1]).toUpperCase() === clean(a.ParcelAddress).toUpperCase(),
      'Conflicting place address',
    )
    const city = clean(target[2]).toUpperCase()
    ensure(
      /^[A-Z][A-Z .'-]+$/.test(city) &&
        !/^(NA|N A|UNKNOWN|NONE|TBD|NULL|REDACTED|UNAVAILABLE|UNASSIGNED|NO CITY|MISSING|NOT AVAILABLE|WITHHELD|UNDEFINED|UNK)$/.test(
          city,
        ),
      'Invalid map city',
    )
    address.city_name = city
    address.postal_code = target[3]
  }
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
  if (clean(a.OTHER1)) {
    const link = a.OTHER1.match(
      /^https:\/\/liveacclaim\.co\.somerset\.nj\.us\/AcclaimWeb\/Details\/GetDocumentbyBookPage\/DEED\/(\d+)\/(\d+)$/,
    )
    ensure(
      link && link[1] === a.DeedBkNum && link[2] === a.DeedBkPg,
      'Conflicting deed reference',
    )
  }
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
    a.Duplicate === 'No' &&
    Object.hasOwn(a, 'SalesCode') &&
    ['AddLots', 'Addlots2', 'New_AddLots', 'New_RecordLeadLot'].every(
      (k) => Object.hasOwn(a, k) && !clean(a[k]),
    ) &&
    Object.hasOwn(a, 'SR1ACode') &&
    ['', '00', '07', '10'].includes(clean(a.SR1ACode)) &&
    ['', 'A', 'F', 'Q'].includes(clean(a.SalesCode))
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
        'DeedBkNum IN ' +
          variants(a.DeedBkNum) +
          ' AND DeedBkPg IN ' +
          variants(a.DeedBkPg),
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
    acres = Number(a.Acreage) / 10000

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
      name: 'Somerset parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  // MOD-IV acreage is in ten-thousandths. Check explicit decimal acre descriptions.
  ensure(!clean(a.Acreage) || /^\d+$/.test(a.Acreage), 'Invalid MOD-IV acreage')
  if (acres && /^\d+\.\d+$/.test(clean(a.LandDesc)))
    ensure(
      Math.abs(Number(a.LandDesc) - acres) <= 0.0001,
      'Conflicting lot acreage',
    )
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
  // A trailing unlabeled number is not evidence of living area.
  const description = clean(a.BldgDesc).replace(/\s+\d{3,6}$/, '')
  // MOD-IV Handbook, field 13. Read the separate style token even
  // where a district adds an undocumented material or garage code.
  const stories = description.match(
    /^([1-9](?:\.5)?)S([A-Z]{0,2})(?:[ -]([A-Z23]))?(?:[ ,/-]+\d+[A-Z]*G)*$/,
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
      AL: 'Metal Siding',
      B: 'Brick',
      CB: 'Concrete Block',
      S: 'Stucco',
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
