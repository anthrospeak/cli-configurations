import { load } from 'cheerio'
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

const url = 'https://mcweb1.co.morris.nj.us/MCTaxBoard/SearchTaxRecords.aspx'

const p = 'ctl00$TaxBoardContent$ctl07$'
function form($) {
  const fields = {}
  $('input[type=hidden],input[type=text]').each((_, el) => {
    const name = $(el).attr('name')
    if (name) fields[name] = $(el).val() || ''
  })
  $('select').each((_, el) => {
    fields[$(el).attr('name')] = $(el).find('option').first().val()
  })
  ensure(
    fields.__VIEWSTATE && fields.__EVENTVALIDATION,
    'No state for public record form',
  )
  return fields
}
function encode(fields) {
  return Object.entries(fields)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
    .join('&')
}
const strip = (v) =>
  v
    .trim()
    .replace(/\.\s+(?=\d)/, '.')
    .replace(/^0+(?=\d)/, '')
    .replace(/\.$/, '')
function matchRow($, id) {
  const list = $('tr').filter(
    (_, tr) => $(tr).find('input[alt="Display Tax Records Detail"]').length,
  )
  ensure(
    list.length === 1 && /Detail\$0/.test(list.html()),
    'Expected one result',
  )
  const cells = list
    .first()
    .find('td')
    .map((_, e) => $(e).text().trim())
    .get()
  ensure(
    ['14' + cells[0], strip(cells[1]), strip(cells[2]), cells[3]]
      .filter(Boolean)
      .join('_') === id,
    'Grid parcel mismatch',
  )
  return cells[4]
}

function field($, label) {
  const nodes = $('span[id$="FormView_' + label + '"]')
  ensure(nodes.length === 1, 'Missing or repeated field ' + label)
  return clean(nodes.text())
}
function validateDetail($, id, street, year) {
  const get = (k) => field($, k)
  const { district, block, lot, qual } = parts(id)
  const municipality = get('DisrictNameLabel2').toUpperCase()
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
    1424: 'MORRISTOWN',
    1425: 'MOUNTAIN LAKES BOROUGH',
    1426: 'MOUNT ARLINGTON BOROUGH',
    1427: 'MOUNT OLIVE TOWNSHIP',
    1428: 'NETCONG BOROUGH',
    1429: 'PARSIPPANY TROY-HILLS TOWNSHIP',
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

  ensure(
    districts[district] === municipality &&
      '14' + get('DistrictCode') === district &&
      strip(get('Block')) === block &&
      strip(get('Lot')) === lot &&
      get('QualificationCode') === qual &&
      get('TaxYear') === year &&
      /^20\d\d$/.test(year),
    'Conflicting district, parcel or year',
  )
  ensure(street === get('PropertyLocation'), 'Conflicting property address')
  const address = site(street, municipality)
  ensure(!/^C\d/.test(qual) || address.unit_identifier, 'Unverified unit')
  return address
}
function salesRows($) {
  const grid = $('[id$="_SR1AGridView"]')
  const rows = []
  grid.find('tbody tr').each((i, e) => {
    const cols = $(e)
      .find('td')
      .map((_, x) => clean($(x).text()))
      .get()
    ensure(
      cols.length === 6 &&
        cols[0] &&
        $(e)
          .find('input')
          .attr('onclick')
          ?.includes("'SR1ADetail$" + i + "'"),
      'Incomplete SR1A list',
    )
    rows.push(cols)
  })
  ensure(
    rows.length === $('input[alt="Display SR1A Records Detail"]').length &&
      !/Page\$/.test(grid.html() || ''),
    'Incomplete sales list',
  )
  return rows
}
const panel =
  'ctl00$TaxBoardContent$DetailTabContainer$SalesTabPanel$SR1AGridView'
const reportURL = url.replace('SearchTaxRecords', 'DisplaySR1A')
function validateSale($, id, address, row) {
  const get = (k) => field($, k + 'Label2')
  const { block, lot, qual } = parts(id)
  ensure(
    get('DistrictName').toUpperCase() === address.municipality_name &&
      strip(get('FullBloick')) === block &&
      strip(get('FullLot')) === lot &&
      get('Qual') === qual &&
      get('SerialNumber') === row[0] &&
      get('Price') === row[1] &&
      get('DeedDate') === row[2] &&
      get('Book') === row[3] &&
      get('Page') === row[4],
    'SR1A record conflict',
  )
  ensure(
    JSON.stringify(site(get('PropertyLocation'), address.municipality_name)) ===
      JSON.stringify(address),
    'SR1A situs conflict',
  )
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

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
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

  const names = ['grid', 'detail']
  function request(name) {
    const req = caps.find((c) => c.name === name)?.request
    const report = name.startsWith('report')
    ensure(
      req?.method === (report ? 'GET' : 'POST') &&
        req.url === (report ? reportURL : url) &&
        !req.multiValueQueryString,
      'Unexpected source ' + name,
    )
    return req
  }
  function decode(body) {
    const fields = {}
    for (const pair of body.split('&')) {
      const [k, v] = pair.split('=').map(decodeURIComponent)
      ensure(
        !Object.hasOwn(fields, k) && v != null,
        'Duplicate or missing field',
      )
      fields[k] = v
    }
    return fields
  }
  const args = decode(request('grid').body)
  const id = [
    '14' + args[p + 'BlockDistrictDropDownList'],
    args[p + 'BlockTextBox'],
    args[p + 'LotTextBox'],
    args[p + 'QualCodeTextBox'],
  ]
    .filter(Boolean)
    .join('_')
  parts(id)
  const year = args[p + 'BlockTaxYearDropDownList'].slice(0, 4)
  ensure(
    args[p + 'SearchBlockButton'] === 'Search By Block and Lot' &&
      input.captures.sourceUrl === url,
    'Invalid parcel search',
  )
  const grid = load(await readCapture('grid'))
  const street = matchRow(grid, id)
  ensure(
    request('detail').body ===
      encode({
        ...form(grid),
        __EVENTTARGET: 'ctl00$TaxBoardContent$SearchGridView',
        __EVENTARGUMENT: 'Detail$0',
      }),
    'Wrong detail request',
  )
  const data = load(await readCapture('detail'))
  const address = validateDetail(data, id, street, year)
  ensure(
    clean(grid('#TaxBoardContent_SearchCriteriaTaxYear').text()) === year &&
      clean(
        grid('#TaxBoardContent_SearchCriteriaDistrict').text(),
      ).toUpperCase() === address.municipality_name,
    'Conflicting search header',
  )
  const get = (k) => field(data, k)
  const origin = ['grid', 'detail'],
    cls = get('PropertyClassCode'),
    built = Number(get('YearConstructed'))
  ensure(Number.isInteger(built) && built <= +year, 'Invalid construction year')
  function dollars(text) {
    ensure(
      /^\$(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}$/.test(text),
      'Invalid monetary value',
    )
    const value = Number(text.replace(/[$,]/g, ''))
    ensure(Number.isSafeInteger(Math.round(value * 100)), 'Invalid amount')
    return value
  }

  const sales = []
  function sold(raw, reference) {
    const m = /^(\d\d)\/(\d\d)\/(\d\d)$/.exec(raw)
    ensure(m && /^20\d\d$|^19\d\d$/.test(reference), 'Missing deed date')
    const y = Math.floor(+reference / 100) * 100 + Number(m[3])
    return date(y > +reference ? y - 100 : y, m[1], m[2])
  }
  const latest = get('DeedDate')
  const latestDate = latest && latest !== '00/00/00' ? sold(latest, year) : null
  const book = get('DeedBookNumber'),
    page = get('DeedBookPage')
  const additional = get('AdditionalLots1') || get('AddtionalLots2')
  const refs = (b, p) => {
    if (!b && !p) return null
    ensure(
      [b, p].every((v) => /^[0-9A-Z]+$/.test(v) && !/^0+$/.test(v)),
      'Incomplete deed reference',
    )
    return { book: b, page: p }
  }
  const ref = latestDate ? refs(book, page) : null
  for (const [i, row] of salesRows(data).entries()) {
    const action = 'sale' + i,
      report = 'report' + i
    names.push(action, report)
    ensure(
      request(action).body ===
        encode({
          ...form(data),
          __EVENTTARGET: panel,
          __EVENTARGUMENT: 'SR1ADetail$' + i,
        }),
      'Wrong sale selection',
    )
    const event = await readCapture(action)
    ensure(event.includes("window.open('DisplaySR1A.aspx'"), 'Wrong SR1A page')
    validateDetail(load(event), id, street, year)
    ensure(
      JSON.stringify(salesRows(load(event))) ===
        JSON.stringify(salesRows(data)),
      'Changed sale list',
    )
    request(report)
    const doc = load(await readCapture(report))
    validateSale(doc, id, address, row)
    const sr = (k) => field(doc, k + 'Label2')
    const d = sold(row[2], sr('SR1AYear')),
      price = dollars(row[1])
    ensure(
      +sr('SR1AYear') <= +year &&
        Math.abs(Number(sr('SR1AYear')) - Number(d.slice(0, 4))) <= 2,
      'Inconsistent deed year',
    )
    let deed = refs(row[3], row[4])
    if (d === latestDate) {
      ensure(price === dollars(get('SalesPrice')), 'Conflicting deed amount')
      if (ref && deed)
        ensure(
          +ref.book === +deed.book && +ref.page === +deed.page,
          'Conflicting deed',
        )
      deed = ref || deed
    }
    const value = { ownership_transfer_date: d }
    // Do not assign an unallocated sale to just one lot or taxing district.
    if (
      price > 1 &&
      !additional &&
      !sr('AdditionalLots') &&
      !sr('Comments') &&
      ['', '0', '00', '07'].includes(sr('NUCode'))
    )
      value.purchase_price_amount = price
    ensure(
      !sales.some((s) => s.value.ownership_transfer_date === d),
      'Ambiguous same-day transfers',
    )
    sales.push({
      value,
      deed,
      sources: ['detail', action, report],
      buyer: sr('GranteeName'),
    })
  }
  if (
    latestDate &&
    !sales.some((s) => s.value.ownership_transfer_date === latestDate)
  ) {
    sales.push({
      value: { ownership_transfer_date: latestDate },
      deed: ref,
      sources: ['detail'],
    })
  }
  sales.sort((a, b) =>
    b.value.ownership_transfer_date.localeCompare(
      a.value.ownership_transfer_date,
    ),
  )

  const land = dollars(get('LandValue')),
    building = dollars(get('ImprovementValue')),
    net = dollars(get('NetTaxableValue'))
  ensure(net <= land + building, 'Assessment conflict')
  const empty = {
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const assessment = {
    ...empty,
    tax_year: +year,
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: land + building,
    property_taxable_value_amount: net,
    property_exemption_amount: land + building - net,
  }
  if (/^15/.test(cls)) {
    delete assessment.property_taxable_value_amount
    delete assessment.property_exemption_amount
  }
  const current = dollars(get('CurrentYearTaxes'))
  if (current > 0) assessment.yearly_tax_amount = current
  const taxes = [assessment]
  const prior = dollars(get('LastYearTaxes'))
  if (prior > 0)
    taxes.push({
      ...empty,
      tax_year: +year - 1,
      property_building_amount: null,
      yearly_tax_amount: prior,
    })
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

  if (get('Zoning')) property.zoning = get('Zoning')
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

  const acres = Number(get('Acreage')),
    dimensions = get('LandDescription')
  ensure(Number.isFinite(acres) && acres >= 0, 'Invalid acreage')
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

  // NJ Division of Taxation MOD-IV building codes, including hyphenated descriptions.
  const stories = clean(get('BuildingDescription')).match(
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

  const known = new Map()
  async function party(raw, sources, sale) {
    if (
      !raw ||
      /\b(?:TRUST|TRUSTEE|ESTATE|REDACTED|ET AL|UNKNOWN|NONE|CUSTODIAN|WITHHELD)\b/.test(
        raw,
      )
    )
      return
    const title = (v) =>
      v.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase())
    const company = /^[A-Z0-9 .'&-]+ (?:INC|LLC|LP|CORP|LTD)\.?$/.test(raw)
    const parts = company ? [raw] : raw.split(/\s*&\s*/)
    const parties = []
    for (const name of parts) {
      if (company) {
        parties.push({ name, sunbiz_document_number: null })
        continue
      }
      const m =
        /^([A-Z]{2,}(?:[-'][A-Z]+)*),\s*([A-Z]{2,}(?:[-'][A-Z]+)*)(?: ([A-Z]+)\.?)?$/.exec(
          name,
        )
      if (!m || ['JR', 'SR', 'III', 'IV'].includes(m[3])) return
      parties.push({
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        suffix_name: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
    }
    for (const person of parties) {
      const type = company ? 'company' : 'person',
        key = JSON.stringify(person)
      if (!known.has(key)) {
        const name = type + '_' + known.size
        await writeJson(name, person)
        known.set(key, { name, sources: new Set() })
      }
      const obj = known.get(key)
      for (const src of sources)
        if (!obj.sources.has(src)) {
          await link(
            type + '_has_source_http_request',
            obj.name,
            'source_http_request_' + src,
          )
          obj.sources.add(src)
        }
      if (sale) await link('sales_history_has_' + type, sale, obj.name)
      else await link(type + '_has_property', obj.name, 'property')
    }
  }
  await party(get('OwnersName'), ['detail'])
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i
    await emit('sales_history', s.value, s.sources, key)
    await party(s.buyer, s.sources, key)
    if (s.deed) {
      await emit('deed', s.deed, s.sources, 'deed_' + i)
      await link('sales_history_has_deed', key, 'deed_' + i)
    }
  }
  for (const t of taxes) {
    const key = 'tax_' + t.tax_year
    await emit('tax', t, ['detail'], key)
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
