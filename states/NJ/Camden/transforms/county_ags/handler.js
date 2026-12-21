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
  // The map key pads each numeric block and lot as five digits plus four subdigits.
  function padded(value) {
    const m = /^(\d{1,5})(?:\.(\d{1,4}))?$/.exec(value)
    ensure(m, 'Unsupported map key component')
    return m[1].padStart(5, '0') + (m[2] || '').padStart(4, '0')
  }
  const mapKey = [district, padded(block), padded(lot), qual || '00000'].join('-')
  ensure(
    a.M4_PAMSPIN === id &&
      a.Parcel_MUN === district &&
      a.Parcel_BLOCK === block &&
      a.Parcel_LOT === lot &&
      (!clean(a.Parcel_QCODE) || a.Parcel_QCODE === qual) &&
      a.M4_LEADLOT === id.split('_').join('-') &&
      a.Parcel_UNIQUEID === mapKey,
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
    /^M4_PAMSPIN='([^']+)'$/,
  )?.[1]
  check('parcel', query(id))
  const { a, address } = parcel(JSON.parse(await readCapture('parcel')), id)
  const names = ['parcel'],
    origin = ['parcel'],
    cls = a.M4_PropertyClass,
    built = Number(a.M4_YearConst),
    acres = Number(a.M4_Acreage),
    dimensions = a.M4_LandDesc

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
  if (clean(a.M4_Zoning)) property.zoning = clean(a.M4_Zoning)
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

  ensure(Number.isFinite(built), 'Invalid structure year')
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Camden parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  const size = dimensions?.match(/^([1-9]\d{0,4})X([1-9]\d{0,4})$/i)
  const area = size ? +size[1] * +size[2] : null
  ensure(Number.isFinite(acres) && acres >= 0, 'Invalid reported acreage')
  const landAcres = acres || area / 43560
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
    await emit('deed', { book: a.M4_DeedBkNum, page: a.M4_DeedBkPg }, origin)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }

  const stories = clean(a.M4_BldgDesc).match(
    /^([1-9](?:\.5)?)S(?:F|S|B|CB|AL|W)?[0-9]G$/,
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
    if (/^\d(?:\.5)?SS\dG$/.test(a.M4_BldgDesc))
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
