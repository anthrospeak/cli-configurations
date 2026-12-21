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

// Civil Solutions myiDV, Union County. The polygon can exist without a linked assessment.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/UnionCo/MapServer/3/query'
const fields =
  'MUN,BLOCK,LOT,QUAL,CACRES,HNUM,HADD,UNIQUEID,PAMS_PIN,CCDD,Block_1,Lot_1,Qual_1,Location,Class,Sale_Date,Sale_Book,Sale_Page,Sale_Price,Sale_Nu,Bldg_Desc,Lot_Desc,Additional_Lots,Additional_Lots2,Zone,Lot_Size,Style,Year_Built,Sf_Area,Type_Use,Basement,Finbsmt,New_AddLots,New_RecordLeadLot,BLOCKTRIM,LOTTRIM,QUALTRIM,LEADLOT,PAMSPIN,Error,Duplicate,Y,DateSale,SoldPrice,DateTrans'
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
    'Expected one complete parcel',
  )
  const a = data.features[0].attributes
  const pair = (key) => {
    const m = /^([A-Z0-9]{1,5})(?:\.([A-Z0-9]{1,4}))?$/.exec(key)
    ensure(m, 'Unsupported block or lot')
    return m[1].padStart(5, '0') + (m[2] || '').padStart(4, '0')
  }
  ensure(
    a.PAMS_PIN === id &&
      a.UNIQUEID ===
        [district, pair(block), pair(lot), qual || '00000'].join('-') &&
      a.BLOCK === block &&
      a.LOT === lot &&
      Object.hasOwn(a, 'QUAL') &&
      clean(a.QUAL) === qual,
    'Parcel keys disagree',
  )
  const line = clean(a.HNUM + ' ' + a.HADD)
  ensure(
    typeof a.HNUM === 'string' &&
      typeof a.HADD === 'string' &&
      typeof a.MUN === 'string' &&
      clean(a.HNUM) &&
      clean(a.HADD),
    'Missing property address',
  )
  const address = site(line, clean(a.MUN).toUpperCase())
  const districtNames = {
    2001: 'BERKELEY HEIGHTS',
    2002: 'CLARK',
    2003: 'CRANFORD',
    2004: 'ELIZABETH',
    2005: 'FANWOOD',
    2006: 'GARWOOD',
    2007: 'HILLSIDE',
    2008: 'KENILWORTH',
    2009: 'LINDEN',
    2010: 'MOUNTAINSIDE',
    2011: 'NEW PROVIDENCE',
    2012: 'PLAINFIELD',
    2013: 'RAHWAY TOWNSHIP',
    2014: 'ROSELLE',
    2015: 'ROSELLE PARK',
    2016: 'SCOTCH PLAINS',
    2017: 'SPRINGFIELD',
    2018: 'SUMMIT',
    2019: 'UNION',
    2020: 'WESTFIELD',
    2021: 'WINFIELD',
  }
  ensure(
    districtNames[district] === address.municipality_name,
    'Conflicting municipality',
  )

  ensure(
    address.street_number === clean(a.HNUM) &&
      (clean(a.Lot_Desc) !== 'CONDO' || address.unit_identifier),
    'Ambiguous number or unit',
  )
  if (a.PAMSPIN === null) {
    ensure(
      [
        'CCDD',
        'Location',
        'Class',
        'Sale_Book',
        'Sale_Page',
        'Sale_Price',
        'Lot_Size',
        'SoldPrice',
        'Block_1',
        'Lot_1',
        'Qual_1',
        'LEADLOT',
        'Year_Built',
        'Zone',
        'Bldg_Desc',
        'Lot_Desc',
        'Basement',
        'Finbsmt',
        'Sale_Nu',
      ].every((k) => a[k] === null) &&
        a.Sale_Date === '00/00/00' &&
        a.DateSale < 0,
      'Partial assessment join',
    )
  } else {
    ensure(
      a.CCDD === district &&
        a.PAMSPIN === id &&
        a.LEADLOT === id.replace(/_/g, '-') &&
        a.Error === 'No' &&
        a.Duplicate === 'No' &&
        a.Block_1 === block &&
        a.Lot_1 === lot &&
        clean(a.Qual_1) === qual &&
        a.BLOCKTRIM === block &&
        a.LOTTRIM === lot &&
        clean(a.QUALTRIM) === qual,
      'Conflicting assessment join',
    )
    ensure(clean(a.Location) === line, 'Conflicting property locations')
  }
  return { a, address }
}
function transfer(a) {
  if (
    a.Sale_Date === '00/00/00' &&
    !a.Sale_Book &&
    !a.Sale_Page &&
    !Number(a.Sale_Price) &&
    !a.SoldPrice &&
    (a.DateSale === null || a.DateSale < 0)
  )
    return null
  ensure(
    [a.Sale_Book, a.Sale_Page].every(
      (v) => typeof v === 'string' && /^[A-Z0-9]+$/.test(v) && !/^0+$/.test(v),
    ),
    'Incomplete deed',
  )
  ensure(
    Number.isSafeInteger(a.DateSale) &&
      a.DateSale % 86400000 === 0 &&
      Number.isSafeInteger(a.DateTrans) &&
      a.DateSale <= a.DateTrans,
    'Invalid deed date',
  )
  const date = new Date(a.DateSale).toISOString().slice(0, 10)
  ensure(
    date > '1900-01-01' &&
      date !== '1970-01-01' &&
      a.Sale_Date ===
        date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(2, 4),
    'Conflicting deed dates',
  )
  const sale = { ownership_transfer_date: date }
  if (a.Sale_Price === null && a.SoldPrice === null) return sale
  ensure(
    typeof a.Sale_Price === 'string' &&
      /^\d+$/.test(a.Sale_Price) &&
      Number.isSafeInteger(a.SoldPrice) &&
      Number(a.Sale_Price) === a.SoldPrice,
    'Conflicting prices',
  )
  // No allocation field. A unique book/page can still carry combined
  // consideration even with all three additional-lot columns empty.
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
    cls = a.Class,
    built = Number(a.Year_Built),
    acres = Number(a.Lot_Size),
    dimensions = a.Lot_Desc

  const sale = transfer(a)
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
      (clean(a.Lot_Desc) === 'CONDO' || /^C/.test(parts(id).qual))
        ? 'Unit'
        : 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(a.Lot_Desc) === 'CONDO')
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
  if (clean(a.Zone)) property.zoning = clean(a.Zone)
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Union parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('parcel', { parcel_identifier: id }, origin)
  const listed = clean(dimensions).match(/^([0-9.]+)\s*AC(?:RES?)?$/i)
  ensure(Number.isFinite(acres) && acres >= 0, 'Invalid acreage')
  if (listed && acres)
    ensure(Math.abs(+listed[1] - acres) <= 0.00050001, 'Conflicting acreage')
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
    await emit('sales_history', sale, origin)
    await emit('deed', { book: a.Sale_Book, page: a.Sale_Page }, origin)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  const stories = clean(a.Bldg_Desc).match(
    /^([1-9](?:\.5)?)S(?:F|S|B|CB|AL|W)?(?:[ /]?(?:\d(?:A|U)?G|G\d))?$/,
  )
  if (stories || a.Basement || a.Finbsmt) {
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
    if (stories) structure.number_of_stories = +stories[1]
    if (a.Basement || a.Finbsmt) {
      ensure(
        /^\d+$/.test(a.Basement) &&
          /^\d+$/.test(a.Finbsmt) &&
          +a.Basement >= +a.Finbsmt,
        'Invalid basement totals',
      )
      structure.finished_basement_area = +a.Finbsmt
      structure.unfinished_basement_area = +a.Basement - Number(a.Finbsmt)
    }
    if (/^\d(?:\.5)?SS(?:[ /]?(?:\d(?:A|U)?G|G\d))?$/.test(a.Bldg_Desc))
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
