import * as cheerio from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const pages = ['basic', 'card', 'sales', 'account']
const origin = 'https://tcproperty.co.thurston.wa.us'
function request(page, id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{11}$/.test(id))
    throw invalidSourceRecord;
  if (page === 'account')
    return {
      method: 'GET',
      url: origin + '/ascendweb/parcelinfopaytaxes.aspx',
      multiValueQueryString: { parcel_number: [id] },
    }
  return {
    method: 'GET',
    url: origin + '/propsql/' + (page === 'card' ? 'basic_p' : page) + '.asp',
    multiValueQueryString:
      page === 'card' ? { pn: [id] } : { fe: ['PR'], pn: [id] },
  }
}
function href(page, id) {
  const req = request(page, id)
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + v)
      .join('&')
  )
}
const text = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function rows($, scope = 'tr') {
  return $(scope)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('th,td')
        .toArray()
        .map((c) => text($(c).text())),
    )
}
function single(values, label) {
  if (values.length !== 1 || !values[0])
    throw Error('Missing or ambiguous ' + label)
  return values[0]
}
function field(table, label) {
  return single(
    table.filter((r) => r[0] === label).map((r) => r[1]),
    label,
  )
}
function parsePage($, page, id, previous) {
  const table = page === 'account' ? [] : rows($)
  const record = previous || { id, docs: {} }
  if (page === 'card') {
    if (
      single(
        table
          .filter((r) => /^Parcel Number: \d{11}$/.test(r[0]))
          .map((r) => r[0]),
        'card',
      ) !==
        'Parcel Number: ' + id ||
      clean(field(table, 'Situs Address:')) !== record.street
    )
      throw invalidSourceRecord;
  } else if (page === 'account') {
    // A+ links this parcel's own Property Account Summary. Read only the
    // labeled site header after checking the exact tab URL and parcel.
    const get = (k) =>
      single(
        $('#MainContent_m' + k)
          .toArray()
          .map((e) => text($(e).text())),
        k,
      )
    const m = /^(.+?)\s*,\s*([^,]+), WA (98\d{3}(?:-\d{4})?)$/.exec(
      get('SitusAddress'),
    )
    if (
      get('ParcelNumber') !== id ||
      !m ||
      clean(m[1]) !== record.street ||
      clean(m[2]) !== record.site.city_name
    )
      throw invalidSourceRecord;
    record.site = address(m[1], null, m[2], m[3])
  } else {
    const header = single(
      $('b')
        .toArray()
        .map((e) => text($(e).text()))
        .filter((t) => /^Property:/.test(t)),
      'property number',
    )
    if (
      header !== 'Property: ' + id ||
      !$('th')
        .toArray()
        .some((e) => clean($(e).text()) === page.toUpperCase() + ' INFORMATION')
    )
      throw invalidSourceRecord;
    if (page === 'basic') {
      const line = /^([^,]+),\s*([^,]+)$/.exec(field(table, 'Situs Address:'))
      if (!line) throw Error('Missing or ambiguous property street')
      record.street = clean(line[1])
      record.site = address(line[1], null, line[2], null)
      const links = $('a[href]')
        .toArray()
        .map((a) => $(a).attr('href'))
      for (const tab of pages.slice(1)) {
        const expected = href(tab, id)
        if (
          !links.includes(expected) &&
          !links.includes(expected.replace(origin + '/propsql/', ''))
        )
          throw Error('Missing parcel tab ' + tab)
      }
    }
  }
  record.docs[page] = $
  return record
}

const labels = {
  basic: 'property',
  card: 'property card',
  sales: 'ownership history',
  account: 'property account summary',
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'basic')?.request
    ?.multiValueQueryString?.pn?.[0]
  if (
    caps.length !== pages.length ||
    input.captures.sourceUrl !== href('basic', id)
  )
    throw invalidSourceRecord;
  const edges = []
  const link = (type, from, to) =>
    edges.push({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type, refs = ['basic']) {
    await writeJson(key, value)
    for (const page of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + page,
      )
    return key
  }
  async function attach(type, value, key, refs) {
    await emit(type, value, key, refs)
    await link('property_has_' + type, 'property', key || type)
  }
  let record
  for (const page of pages) {
    const req = caps.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString,
      want = request(page, id)
    if (
      req?.method !== 'GET' ||
      req.url !== want.url ||
      !q ||
      Object.keys(q).length !==
        Object.keys(want.multiValueQueryString).length ||
      Object.keys(want.multiValueQueryString).some(
        (k) =>
          JSON.stringify(q[k]) !==
          JSON.stringify(want.multiValueQueryString[k]),
      )
    )
      throw Error('Conflicting A+ request')
    record = parsePage(cheerio.load(await readCapture(page)), page, id, record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
    await attach(
      'file',
      {
        name: 'Thurston County ' + labels[page] + ' ' + id,
        original_url: href(page, id),
      },
      'file_' + page,
      [page],
    )
  }
  const { site, docs } = record
  const basic = rows(docs.basic)
  const use = field(basic, 'Use Code:')
  const property = {
    parcel_identifier: id,
    property_type: use === '11 Single Unit' ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: field(basic, 'Abbreviated Legal:'),
  }
  if (field(basic, 'Property Type:') === 'RES')
    property.property_usage_type = 'Residential'
  if (field(basic, 'Property Type:') === 'MOB') {
    property.property_type = 'MobileHome'
    property.property_usage_type = 'Residential'
  }
  const legal = property.property_legal_description_text
  const plat = /\bPlat (.+?) (?:BLK|LT) /.exec(legal)
  if (plat) property.subdivision = plat[1]
  const units = basic.find((r) => r[0] === 'Total Living Units:')?.[1]
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  const survey = /^(\d\d?) (\d+[NS]?) (\d+[WE])$/.exec(
    field(basic, 'Sect/Town/Range:'),
  )
  if (survey)
    await attach('location', {
      section: survey[1],
      township: survey[2],
      range: survey[3],
      block: /\bBLK ([A-Z0-9]+) LT /.exec(legal)?.[1] || null,
      lot: /\bLT ([A-Z0-9]+) Document /.exec(legal)?.[1] || null,
    })
  await emit(
    'normalized_address',
    site,
    'normalized_address',
    pages.filter((p) => ['basic', 'card', 'account'].includes(p)),
  )
  await link('property_has_address', 'property', 'normalized_address')

  function money(s) {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
      throw Error('Invalid amount ' + s)
    const n = Number(s.replace(/[$,]/g, ''))
    if (!Number.isFinite(n)) throw Error('Invalid amount')
    return n
  }

  function matrix(table, label, n) {
    const row = single(
      table.filter((r) => r[0] === label),
      label,
    ).slice(1)
    if (!row.length || (n && row.length !== n)) throw invalidSourceRecord;
    return row
  }
  const valuePage = docs.value ? 'value' : 'card'
  const vals = rows(docs[valuePage])
  const years = matrix(vals, 'Tax Year'),
    taxes = new Map()
  const columnsByName = [
    'Assessment Year',
    'Market Value Land',
    'Market Value Buildings',
    'Market Value Total',
  ].map((k) => matrix(vals, k, years.length))
  for (const [i, y] of years.entries()) {
    const [assess, land, building, total] = columnsByName.map((c) => c[i])
    if (
      !/^20\d\d$/.test(y) ||
      Number(assess) !== Number(y) - 1 ||
      taxes.has(y) ||
      money(land) + (building ? money(building) : 0) !== money(total)
    )
      throw invalidSourceRecord;
    taxes.set(y, {
      tax_year: Number(y),
      property_land_amount: money(land),
      property_building_amount: building ? money(building) : null,
      property_market_value_amount: money(total),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    })
  }

  const lotDefaults = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  }
  const layoutDefaults = {
    space_type: null,
    space_type_index: null,
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    is_finished: null,
    furnished: null,
    paint_condition: null,
    flooring_wear: null,
    clutter_level: null,
    visible_damage: null,
    countertop_material: null,
    cabinet_style: null,
    fixture_finish_quality: null,
    design_style: null,
    natural_light_quality: null,
    decor_elements: null,
    pool_type: null,
    pool_equipment: null,
    spa_type: null,
    safety_features: null,
    view_type: null,
    lighting_features: null,
    condition_issues: null,
    is_exterior: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
  }
  const utilityDefaults = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  const structureDefaults = {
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
  const personDefaults = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
  const card = rows(docs.card)
  if (
    field(card, 'UseCode:') !== use ||
    field(card, 'Abbreviated Legal:') !==
      property.property_legal_description_text ||
    field(card, 'Property Type:') !== field(basic, 'Property Type:') ||
    field(card, 'Sect/Town/Range:') !== field(basic, 'Sect/Town/Range:') ||
    field(card, 'Total Living Units:') !== units
  )
    throw Error('Inconsistent property card')
  await attach('parcel', { parcel_identifier: id }, 'parcel', ['basic', 'card'])
  for (const [y, t] of taxes) await attach('tax', t, 'tax_' + y, ['card'])
  const acres = field(card, 'Lot Acreage'),
    sq = field(card, 'Lot Square Footage')
  const lot = { ...lotDefaults }
  if (acres !== 'Not Listed') {
    lot.lot_size_acre = money(acres)
    if (lot.lot_size_acre > 0)
      lot.lot_type =
        lot.lot_size_acre > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
  }
  if (sq !== 'Not Listed') lot.lot_area_sqft = money(sq)
  if (lot.lot_area_sqft || lot.lot_size_acre)
    await attach('lot', lot, 'lot', ['card'])
  function info(label) {
    const values = []
    for (const row of card) {
      if (row[0] === label) values.push(row[1])
      if (row[3] === label) values.push(row[4])
    }
    if (values.length > 1) throw Error('Ambiguous residential field ' + label)
    return values[0] || null
  }
  const manufactured = !!info('Manufacturer:')
  const yearBuilt = info(manufactured ? 'Year Built:' : 'Year Built')
  if (manufactured) {
    property.property_type =
      info('Width Type:') === 'SINGLE'
        ? 'ManufacturedHousingSingleWide'
        : info('Width Type:') === 'DOUBLE'
          ? 'ManufacturedHousingMultiWide'
          : 'ManufacturedHome'
    property.property_usage_type = 'Residential'
  }
  if (yearBuilt) {
    if (!/^(18|19|20)\d\d$/.test(yearBuilt)) throw Error('Invalid year built')
    property.property_structure_built_year = Number(yearBuilt)
    property.build_status = 'Improved'
  }
  const structure = { ...structureDefaults }
  const areas = {
    'Main Finished Area': 'finished_base_area',
    'Upper Finished Area': 'finished_upper_story_area',
    'Basement Finished Area': 'finished_basement_area',
  }
  for (const [label, key] of Object.entries(areas))
    if (info(label)) structure[key] = money(info(label))
  if (info('Roofing Material') === 'ASPHALT-SHNG')
    structure.roof_material_type = 'Shingle'
  if (info('Roofing Material') === 'COMPOSITION')
    structure.roof_material_type = 'Composition'
  if (info('Exterior Wall Type') === 'HARDIPLANK')
    structure.exterior_wall_material_primary = 'Fiber Cement Siding'
  const stories = {
    '1 1/2 STORY': 1.5,
    '2 STORY': 2,
    '1 STORY': 1,
    '3 STORY': 3,
  }[info('Construction')]
  if (stories) structure.number_of_stories = stories
  const hasStructure = Object.values(structure).some((x) => x != null)
  if (hasStructure) await attach('structure', structure, 'structure', ['card'])
  const utility = { ...utilityDefaults }
  utility.water_source_type =
    { WELL: 'Well', PUBLIC: 'Public' }[info('Water Source:')] || null
  utility.sewer_type =
    { SEPTIC: 'Septic', PUBLIC: 'Public' }[info('Sewer Type:')] || null
  utility.heating_system_type =
    {
      'HTPUMP/AC': 'HeatPump',
      'HEAT PUMP': 'HeatPump',
      BASEBOARD: 'Baseboard',
    }[info('Heat Type')] || null
  const fuel = {
    ELECTRIC: 'Electric',
    PROPANE: 'Propane',
    OIL: 'Oil',
    WOOD: 'Wood',
  }[info('Fuel Type')]
  if (fuel) utility.heating_fuel_type = fuel
  if (Object.values(utility).some((x) => x != null))
    await attach('utility', utility, 'utility', ['card'])
  let index = 0
  async function layout(space_type, n, area) {
    if (!Number.isSafeInteger(n) || n > 100 || n < 0)
      throw Error('Invalid room count')
    for (let j = 1; j <= n; j++) {
      const key = 'layout_' + ++index
      const room = {
        ...layoutDefaults,
        space_type,
        space_type_index: String(j),
        size_square_feet: area,
        is_exterior: false,
        is_finished: true,
      }
      if (space_type === 'Living Area') room.livable_area_sq_ft = area
      await attach('layout', room, key, ['card'])
      if (hasStructure) await link('layout_has_structure', key, 'structure')
    }
  }
  const living = manufactured
    ? Number(info('Living Area:'))
    : Object.values(areas).reduce((sum, k) => sum + (structure[k] || 0), 0)
  if (living) {
    property.livable_floor_area = String(living)
    await layout('Living Area', 1, living)
  }
  if (info('Number of Bedrooms'))
    await layout('Bedroom', Number(info('Number of Bedrooms')), null)
  if (info('Full Baths'))
    await layout('Full Bathroom', Number(info('Full Baths')), null)
  const parties = new Map()
  function title(s) {
    return s ? s[0] + s.slice(1).toLowerCase() : null
  }
  async function party(name, owner) {
    if (
      !name ||
      /\b(TRUST|TRUSTEE|ESTATE|HEIRS|UNKNOWN|ET AL|REVOCABLE|REDACTED)\b/.test(
        name,
      )
    )
      return
    let type, data
    if (/\b(?:LLC|LP|INC|CORP|CORPORATION|LTD)\.?$/.test(name)) {
      type = 'company'
      data = { name, sunbiz_document_number: null }
    } else {
      const m = (
        owner ? /^([A-Z]+), ([A-Z]+)(?: ([A-Z]+))?$/ : /^([A-Z]+) ([A-Z]+)$/
      ).exec(name)
      if (
        !m ||
        /\b(?:BANK|ASSOCIATION|HOMES|COUNTY|CITY|DEVELOPMENT|PROPERTIES|LLC|INC|CO|JR|SR|II|III)\b/.test(
          name,
        )
      )
        return
      type = 'person'
      data = {
        ...personDefaults,
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: title(m[3]),
      }
    }
    const token = JSON.stringify(data)
    if (!parties.has(token)) {
      const key = type + '_' + (parties.size + 1)
      await emit(type, data, key, owner ? ['basic', 'card'] : ['sales'])
      parties.set(token, { type, key, owner })
    } else if (!owner && parties.get(token).owner) {
      const p = parties.get(token)
      await link(
        type + '_has_source_http_request',
        p.key,
        'source_http_request_sales',
      )
      p.owner = false
    }
    return parties.get(token)
  }
  const names = basic.filter((r) => r[0] === 'Owner').map((r) => r[2])
  const onCard = card.filter((r) => r[0] === 'Owner:').map((r) => r[1])
  if (JSON.stringify(names) !== JSON.stringify(onCard))
    throw Error('Inconsistent owner names')
  for (const name of new Set(names)) {
    const who = await party(name, true)
    if (who) await link(who.type + '_has_property', who.key, 'property')
  }

  const transfers = [],
    seen = new Set()
  const columns = [
    'Sale Date',
    'Price',
    'Excise',
    'Sale Type',
    'Recording Number',
    'Seller',
    'Buyer',
    'Multiple parcel sale?',
    'Sale Verify',
  ]
  const history = rows(docs.sales)
  const empty = text(docs.sales('body').text()).includes(
    'No sales records on file.',
  )
  for (let i = 0; i < history.length; i++) {
    const title = history[i][0]
    if (!/^Sale number [0-9]+$/.test(title)) continue
    const n = Number(title.slice(12))
    if (
      !Number.isInteger(n) ||
      n < 1 ||
      (transfers.length && n !== transfers.at(-1).n - 1)
    )
      throw invalidSourceRecord;
    const fields = columns.map((name, j) => {
      const row = history[i + j + 1]
      if (row?.length !== 3 || row[0] || row[1] !== name)
        throw invalidSourceRecord;
      return row[2]
    })
    const [
      date,
      price,
      excise,
      type,
      instrument,
      seller,
      buyer,
      multi,
      verify,
    ] = fields
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
    if (!m || m[3] < '1901' || !['N', 'Y'].includes(multi))
      throw Error('Missing date or parcel flag')
    const iso = m[3] + '-' + m[1] + '-' + m[2]
    if (
      new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso ||
      (transfers.length && transfers.at(-1).sale.ownership_transfer_date < iso)
    )
      throw invalidSourceRecord;
    if (instrument && seen.has(instrument)) throw invalidSourceRecord;
    if (instrument) seen.add(instrument)
    const sale = { ownership_transfer_date: iso }
    if (multi === 'N' && price && money(price) > 0)
      sale.purchase_price_amount = money(price)
    transfers.push({
      n,
      fields,
      sale,
      excise,
      instrument,
      type,
      seller,
      buyer,
      verify,
    })
  }
  if (
    !transfers.length !== empty ||
    history.filter((r) => r[1] === 'Sale Date').length !== transfers.length ||
    (transfers.length && transfers.at(-1).n !== 1)
  )
    throw invalidSourceRecord;

  // The printable card repeats the chain in blocks of up to three. Check
  // the duplicated fields before mapping the detailed transfer rows.
  const cardColumns = [
    'Sale Date:',
    'Price:',
    'Excise:',
    'Sale Type:',
    'Recording Number:',
    'Seller:',
    'Buyer:',
    'Multiple Parcel Sale:',
  ]
  for (const [j, label] of cardColumns.entries()) {
    const values = card.filter((r) => r[0] === label).flatMap((r) => r.slice(1))
    if (
      values.length !== transfers.length ||
      values.some((s, i) => s !== transfers[i].fields[j])
    )
      throw invalidSourceRecord;
  }

  for (const [i, row] of transfers.entries()) {
    const { sale, excise, instrument, type } = row
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', sale, key, ['sales'])

    await link('property_has_sales_history', 'property', key)
    const kind = {
      'STATUTRY WARNTY DEED': 'Warranty Deed',
      'QUIT CLAIM DEED': 'Quitclaim Deed',
      'WARRANTY DEED': 'Warranty Deed',
      'BARGAIN & SALE DEED': 'Bargain and Sale Deed',
    }[type]
    if (instrument || kind) {
      const deed = {}
      if (instrument) deed.instrument_number = instrument
      if (kind) deed.deed_type = kind
      await emit('deed', deed, 'deed_' + (i + 1), ['sales'])
      await link('sales_history_has_deed', key, 'deed_' + (i + 1))
      await link('deed_has_file', 'deed_' + (i + 1), 'file_sales')
    }
    for (const name of new Set([row.buyer, row.seller])) {
      const who = await party(name, false)
      if (who) await link('sales_history_has_' + who.type, key, who.key)
    }
  }

  await emit('property', property, 'property', ['basic', 'card'])
  for (const edge of edges) await writeRelationship(edge)
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
