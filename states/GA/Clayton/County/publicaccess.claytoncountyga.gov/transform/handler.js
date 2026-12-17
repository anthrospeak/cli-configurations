import { load } from 'cheerio'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (s) => tidy(s).toUpperCase()
function street(line) {
  const tokens = upper(line).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  if (
    !/^\d+[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw Error('Expected an unambiguous street without a unit')
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    PLACE: 'PL',
    DRIVE: 'DR',
    TRACE: 'TRCE',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  const last = tokens[tokens.length - 1]
  const suffix = suffixes[last] || last
  const hasSuffix =
    tokens.length > 1 &&
    /^(ST|RD|PL|DR|TRCE|CIR|AVE|CT|LN|BLVD|TRL|PKWY|HWY|TER|WAY|PT|CV|XING|PASS|RDG|PLZ|WALK|PATH|RUN|SQ|BND|GLN|LOOP|VW|HL|CRK|GRV|MNR|MDW|VLY|PARK|HTS|LNDG|SPGS|LK)$/.test(
      suffix,
    )
  if (hasSuffix) tokens.pop()
  const pre = tokens.length > 1 && dir(tokens[0]) ? tokens.shift() : null
  if (!tokens.length || tokens.some(dir)) throw Error('Ambiguous street direction')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
  }
}

function date(s) {
  const v = tidy(s)
  if (!v) return null
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const raw = numeric
    ? numeric[3] + '-' + numeric[1].padStart(2, '0') + '-' + numeric[2].padStart(2, '0')
    : v
  if (!/^\d{4}-\d\d-\d\d$/.test(raw) || new Date(raw).toISOString().slice(0, 10) !== raw)
    throw Error('Invalid date')
  return raw
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (n) => captures.find((c) => c.name === n).request
  const data = JSON.parse(await readCapture('gis'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.parcelid
  if (
    !id ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    req('gis').multiValueQueryString.where[0] !== "parcelid='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    upper(row.siteaddres) !== upper(row.streetno + ' ' + row.streetname) ||
    !row.sitecity ||
    !/^\d{5}$/.test(row.sitezip5)
  )
    throw Error('Conflicting or incomplete Clayton parcel')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  const address = {
    ...street(row.siteaddres),
    city_name: upper(row.sitecity),
    postal_code: row.sitezip5,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Clayton',
    route_number: null,
    unit_identifier: null,
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { emit, link, row, feature, id, req, address, captures }
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}
async function cards(ctx) {
  const c = await context(ctx)
  const { id, req, row, emit, link } = c
  const tables = {}
  let year
  for (const { name: key } of c.captures) {
    const name = key.replace(/-/g, '_')
    if (name === 'gis') continue
    const q = req(key).multiValueQueryString
    const $ = load(await ctx.readCapture(key))
    if (
      q.mode[0] !== name ||
      q.pin[0] !== id ||
      $('#hdXPin').attr('value') !== id ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + id ||
      upper($('h1 td.DataletHeaderBottom').last().text()) !== upper(row.siteaddres) ||
      upper($('input[name="hdMode"]').attr('value')) !== upper(name)
    )
      throw Error('Wrong parcel, street or card mode for ' + name)
    const cardYear = number($('#hdXTaxYr').attr('value'))
    if (!cardYear || (year && year !== cardYear)) throw Error('Mismatched tax years')
    year = cardYear
    if (!$('div[id^="datalet_div"]').length && !/-- No Data --/.test($('.holder').text()))
      throw Error('Missing parcel tables')
    $('div[id^="datalet_div"]').each((_, div) => {
      const key = $(div).attr('name')
      const rows = []
      $(div)
        .find('table[id] tr')
        .each((_, tr) => {
          const cells = $(tr)
            .children('td')
            .toArray()
            .map((td) => tidy($(td).text()))
          if (cells.some(Boolean)) rows.push(cells)
        })
      if (tables[key]) throw Error('Ambiguous data section ' + key)
      tables[key] = rows
    })
  }
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  async function property(extra = {}, ...sources) {
    const single = upper(row.landused) === 'RESIDENTIAL 1 FAMILY'
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: single ? 'SingleFamily' : 'LandParcel',
        ...(single ? { property_usage_type: 'Residential', number_of_units: 1 } : {}),
        property_legal_description_text: tidy(row.lot) || null,
        subdivision: tidy(row.subdname) || null,
        ...extra,
      },
      'gis',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const point = c.feature.centroid
    if (
      !Number.isFinite(point?.x) ||
      !Number.isFinite(point?.y) ||
      point.x < -85 ||
      point.x > -83 ||
      point.y < 33 ||
      point.y > 34
    )
      throw Error('Invalid geographic centroid')
    await emit(
      'location',
      'location',
      {
        longitude: point.x,
        latitude: point.y,
        township: null,
        range: null,
        section: null,
        block: null,
        lot: /^LOT (\d+[A-Z]?)$/.exec(upper(row.lot))?.[1] || null,
      },
      'gis',
    )
    await link('property_has_location', 'property', 'location')
  }
  async function file(mode, label) {
    await emit(
      'file',
      'file',
      {
        name: 'Clayton County ' + label + ' ' + id,
        original_url:
          req(mode.replace(/_/g, '-')).url +
          '?mode=' +
          mode +
          '&UseSearch=no&pin=' +
          encodeURIComponent(id),
      },
      mode,
    )
    await link('property_has_file', 'property', 'file')
  }
  return { ...c, fields, rows, year, property, file }
}

// Only one residence card per parcel is supported. The datalet's permit
// amount is not a fee, and an assessor year is not a permit close date.
async function buildings(c) {
  const { id, emit, link, fields, rows, row } = c
  const home = fields('RESIDENTIAL')
  const permit = fields('PERMITS')
  const issued = rows('PERMITS_SUMMARY')
  const year = number(home['Year Built']),
    area = number(home['Living Area'])
  if (
    home['Card #'] !== '1' ||
    home['% Complete'] !== '100%' ||
    !(area > 0) ||
    !(year > 0 && year <= c.year) ||
    upper(row.landused) !== 'RESIDENTIAL 1 FAMILY'
  )
    throw Error('Expected a completed single-family dwelling')
  const detached = permit['Permit Type'] === 'SINGLE FAMILY DETACHED'
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: tidy(row.lot) || null,
    number_of_units: 1,
    build_status: 'Improved',
    property_structure_built_year: year,
    ...(detached ? { structure_form: 'SingleFamilyDetached' } : {}),
  }
  const sources = ['residential', ...(detached ? ['permits_summary'] : [])]
  await c.property({ ...property, zoning: fields('LAND_MAIN').Zoning || null }, ...sources, 'land')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  await link('property_has_parcel', 'property', 'parcel')

  const records = []
  for (const [num, , when, status] of issued) {
    if (!num || records.some((r) => r.value.permit_number === num)) throw Error('Ambiguous permit')
    const detail = permit['Permit #'] === num ? permit : {}
    if (detail.Address && upper(detail.Address) !== upper(row.siteaddres))
      throw Error('Conflicting permit street')
    const type = upper(detail['Permit Type'])
    const closed = date(detail['Closed Date'])
    const original = type === 'SINGLE FAMILY DETACHED' && closed && Number(closed.slice(0, 4)) === year
    records.push({
      original,
      mode: 'permits_summary',
      value: {
        permit_number: num,
        permit_issue_date: date(when),
        permit_close_date: closed,
        improvement_status: /Closed Permit/i.test(status)
          ? 'Completed'
          : /Cancel/i.test(status)
            ? 'Cancelled'
            : null,
        improvement_type: original
          ? 'ResidentialConstruction'
          : /ROOF/.test(type)
            ? 'Roofing'
            : /POOL/.test(type)
              ? 'PoolSpaInstallation'
              : 'GeneralBuilding',
        ...(original ? { improvement_action: 'New' } : {}),
      },
    })
  }
  if (!records.some((r) => r.original))
    records.unshift({
      original: true,
      mode: 'residential',
      value: {
        improvement_type: 'ResidentialConstruction',
        improvement_status: 'Completed',
        improvement_action: 'New',
      },
    })
  for (const [, desc, , , , , when, , , size] of rows('OBY')) {
    const built = number(when)
    const kind = /RES POOL/.test(desc) ? 'PoolSpaInstallation' : 'GeneralBuilding'
    records.push({
      mode: 'oby',
      description: [desc, when, size && size + ' sq ft'].filter(Boolean).join(', '),
      value: {
        improvement_type: kind,
        improvement_status: built > 0 && built <= c.year ? 'Completed' : null,
      },
    })
  }
  if (records.filter((r) => r.original).length !== 1) throw Error('Ambiguous construction record')

  for (const [index, { mode, value }] of records.entries()) {
    const name = 'property_improvement_' + index
    await emit(
      'property_improvement',
      name,
      { contractor_type: null, completion_date: null, ...value },
      mode,
    )
    await link('property_has_property_improvement', 'property', name)
  }
  const walls = home['Exterior Walls']?.split(' - ')[1]
  const foundation = home.Foundation?.split(' - ')[1]
  const structure = {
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
    architectural_style_type: upper(row.structype) === 'RANCH' ? 'Ranch' : null,
    attachment_type: detached ? 'Detached' : null,
    number_of_stories: number(home.Stories),
    foundation_type:
      {
        SLAB: 'Slab on Grade',
        'CRAWL SPACE': 'Crawl Space',
        'HALF BASEMENT': 'Partial Basement',
        'FULL BASEMENT': 'Full Basement',
      }[foundation] || null,
    exterior_wall_material_primary: /^BRICK/.test(walls) ? 'Brick' : null,
    // FRAME & BRICK / STONE gives no surface proportions or trim detail.
    exterior_wall_material_secondary: null,
    finished_basement_area: number(home['Finished Basement Area']),
    unfinished_basement_area: number(home['Unfinished Basement Area']),
  }
  await emit('structure', 'structure', structure, 'gis', ...sources)
  const layout = {
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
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
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    space_type: 'Building',
    space_type_index: '1',
    building_number: 1,
    built_year: year,
    livable_area_sq_ft: area,
    is_finished: true,
    is_exterior: false,
  }
  await emit('layout', 'layout', layout, 'residential')
  await link('property_has_layout', 'property', 'layout')
  await link('property_has_structure', 'property', 'structure')
  await link('layout_has_structure', 'layout', 'structure')
  let i = 0
  for (const [label, space_type] of [
    ['Bedrooms', 'Bedroom'],
    ['Full Baths', 'Full Bathroom'],
    ['Half Baths', 'Half Bathroom / Powder Room'],
  ]) {
    for (let n = 0; n < number(home[label]); n++) {
      const name = 'layout_room_' + ++i
      await emit(
        'layout',
        name,
        { ...layout, built_year: null, livable_area_sq_ft: null, space_type, space_type_index: '1.' + i },
        'residential',
      )
      await link('property_has_layout', 'property', name)
      await link('layout_has_layout', 'layout', name)
    }
  }
}

// Tax Commissioner amounts are cycle bills including charges to date. Paid
// and due columns are neither additional taxes nor original assessments.
async function assessments({ year, rows, fields, emit, link }) {
  if (number(fields('DEK_PROFILE')['Tax Year']) !== year) throw Error('Wrong tax summary')
  const totals = new Map()
  const cycles = new Set()
  function entry(y) {
    if (!/^\d{4}$/.test(y)) throw Error('Bad tax year')
    if (!totals.has(y))
      totals.set(y, {
        tax_year: Number(y),
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
    return totals.get(y)
  }
  for (const [y, cycle, billed] of rows('DEK_PROF_C6')) {
    const key = y + '/' + cycle
    if (cycles.has(key) || number(billed) === null) throw Error('Duplicate or empty bill')
    cycles.add(key)
    const tax = entry(y)
    tax.yearly_tax_amount = Math.round(((tax.yearly_tax_amount || 0) + number(billed)) * 100) / 100
    if (+y === year) tax.millage_rate = number(rows('DEK_PROF_C1')[0][5])
  }
  if (!cycles.size) throw Error('No annual tax rows')
  for (const [y, land, building, , total] of rows('VALUE_HISTORY_MAIN')) {
    const tax = entry(y)
    if (tax.property_market_value_amount !== undefined) throw Error('Ambiguous appraisal')
    tax.property_building_amount = number(building)
    if (land) tax.property_land_amount = number(land)
    if (total) tax.property_market_value_amount = number(total)
  }
  for (const [y, , , assessed] of rows('VALUE_HIST_ASMT')) {
    if (assessed) entry(y).property_assessed_value_amount = number(assessed)
  }
  for (const [y, tax] of totals) {
    const sources = []
    if (tax.yearly_tax_amount != null) sources.push('dek_profile')
    if (tax.property_market_value_amount != null || tax.property_assessed_value_amount != null)
      sources.push('value_history_main')
    if (!sources.length) throw Error('Empty assessment')
    const name = 'tax_' + y
    await emit('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
  }
}
async function currentDistrict({ year, fields, emit, link }) {
  const label = fields('DEK_PROFILE')['Tax District/Description']?.replace(/^\d+ - /, '')
  if (label) {
    const type =
      label === 'COUNTY FIRE'
        ? 'Fire District'
        : /^(FOREST PARK|JONESBORO|LOVEJOY|RIVERDALE|MORROW|LAKE CITY|MOUNTAIN VIEW)$/.test(label)
          ? 'Municipal'
          : null
    await emit(
      'tax_jurisdiction',
      'tax_jurisdiction',
      { jurisdiction_name: label, jurisdiction_type: type },
      'dek_profile',
    )
    await link('tax_has_tax_jurisdiction', 'tax_' + year, 'tax_jurisdiction')
  }
  // Clayton Tax Commissioner, TCO-HB870-Town-Hall-Presentation-9.26.pdf,
  // exemption codes. No dollar amounts extrapolated from another tax year.
  const type = { H1: 'Homestead', H5: 'Wid/Vet/Dis' }[fields('DEK_PROF_C2_2').Exemptions]
  if (type && label) {
    await emit('tax_exemption', 'tax_exemption', { exemption_type: type, tax_year: year }, 'dek_profile')
    await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')
  }
}

// The residence card and the earlier GIS snapshot each report one transfer.
// Coalesce identical sales. Never mix the older deed citation into a newer sale.
async function transfers({ row, fields, emit, link }) {
  const current = fields('APPEAL_SALE_INFO')
  const records = new Map()
  function add(day, price, source) {
    if (!day) return
    const entry = records.get(day) || { sale: { ownership_transfer_date: day }, sources: [] }
    if (price > 0) {
      if (entry.sale.purchase_price_amount && price !== entry.sale.purchase_price_amount)
        throw Error('Conflicting consideration')
      entry.sale.purchase_price_amount = price
    }
    entry.sources.push(source)
    records.set(day, entry)
  }
  add(date(current['Latest Sale Date']), number(current['Sale Price']), 'residential')
  if (row.saledate)
    add(
      date(String(row.saledate).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')),
      number(row.saleprice),
      'gis',
    )
  if (!records.size) throw Error('No dated transfer')
  for (const [i, day] of [...records.keys()].sort().reverse().entries()) {
    const { sale, sources } = records.get(day)
    const name = 'sales_history_' + i
    await emit('sales_history', name, sale, ...sources)
    await link('property_has_sales_history', 'property', name)

    if (
      sources.includes('gis') &&
      day.startsWith(row.deedyear) &&
      /^\d+$/.test(row.currentdee) &&
      /^\d+$/.test(row.currentd_1)
    ) {
      await emit('deed', 'deed', { book: row.currentdee, page: row.currentd_1 }, 'gis')
      await link('sales_history_has_deed', name, 'deed')
    }
  }
}

function person(name, surnameFirst = false) {
  const parts = upper(name).replace(/[.,]/g, '').split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts[parts.length - 1]]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts.some((p) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p)))
    throw Error('Ambiguous name')
  const title = (s) => s.toLowerCase().replace(/(^|['-])[a-z]/g, (c) => c.toUpperCase())
  const last = title(surnameFirst ? parts.shift() : parts.pop())
  return {
    first_name: title(parts.shift()),
    last_name: last,
    middle_name: parts.map(title).join(' ') || null,
    suffix_name: suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

async function owners({ rows, emit, link }) {
  // Current owners are listed surname first. A separate digest row describes
  // January 1; it cannot establish the current title or date of acquisition.
  for (const [i, [first, second, line, line2, city, state, zip]] of rows('DEK_PROF_P3').entries()) {
    // Some business names wrap across both fixed-width columns.
    const continuation = /^& /.test(second) && / (LLC|INC|CORP|LTD|LP)$/.test(second) && / & /.test(first)
    const names = continuation ? [first + ' ' + second] : [first, second].filter(Boolean)
    const mail = 'normalized_address_mail_' + i
    const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(zip)
    const hasMail = /^\d+ /.test(line) && !line2 && city && state && postal
    if (hasMail) {
      await emit(
        'normalized_address',
        mail,
        {
          ...street(line),
          city_name: upper(city),
          state_code: upper(state),
          country_code: 'US',
          postal_code: postal[1],
          plus_four_postal_code: postal[2] || null,
          unit_identifier: null,
          route_number: null,
        },
        'dek_profile',
      )
    }
    for (const [j, owner] of names.entries()) {
      const type = /\b(LLC|INC|CORP|LTD|LP|COMPANY)\b/i.test(owner) ? 'company' : 'person'
      const name = type + '_owner_' + i + '_' + j
      const value =
        type === 'company' ? { name: owner, sunbiz_document_number: null } : person(owner, true)
      await emit(type, name, value, 'dek_profile')
      await link(type + '_has_property', name, 'property')
      if (hasMail) await link(type + '_has_mailing_address', name, mail)
    }
  }
}
export async function handler(ctx) {
  const c = await cards(ctx)
  await buildings(c)
  await owners(c)
  await assessments(c)
  await currentDistrict(c)
  await transfers(c)
  await c.file('residential', 'residential characteristics')
}
