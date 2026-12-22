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
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    !/[A-Z]/.test(tokens.join('')) ||
    /\b(?:UNASSIGNED|UNKNOWN|NONE|NULL|TBD|VACANT|NO ADDRESS|UNAVAILABLE|N\/A|UNDETERMINED|NOT ASSIGNED|UNNAMED)\b|[,&/]/.test(
      upper(line),
    ) ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return raw
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}

const root = 'https://publicaccess.claytoncountyga.gov'
async function cards({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const required = [
    'residential',
    'land',
    'oby',
    'dek-profile',
    'value-history-main',
    'permits-summary',
    'report',
    'transfers',
  ]
  const names = new Set(captures.map((c) => c.name))
  if (
    names.size !== captures.length ||
    required.some((key) => !names.has(key)) ||
    captures.some((c) => !required.includes(c.name) && !/^dek-profile-(\d{4})$/.test(c.name))
  )
    throw invalidSourceRecord;
  const req = (n) => captures.find((c) => c.name === n).request
  const tables = {},
    profiles = new Map()
  let id, year, site, primary
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  for (const { name: key, request } of captures) {
    if (request.method !== 'GET' || !request.url.startsWith(root + '/'))
      throw Error('Unexpected Clayton request')
    await writeJson(source(key), request)
    const doc = input.capture_documents?.[key]
    if (doc) await link('source_http_request_has_source_document', source(key), doc)
    if (key === 'report' || key === 'transfers') continue
    const q = request.multiValueQueryString
    const $ = load(await readCapture(key))
    const prior = /^dek-profile-(\d{4})$/.exec(key)?.[1]
    const mode = prior ? 'dek_profile' : key.replace(/-/g, '_')
    const pin = $('#hdXPin').attr('value')
    const line = $('h1 td.DataletHeaderBottom[align="right"]')
    const current = upper(line.text())
    const y = $('#hdXTaxYr').attr('value')
    if (
      request.url !== root + '/Datalets/Datalet.aspx' ||
      !/^\d{5}[A-Z]? [A-Z0-9]{4,7}$/.test(pin) ||
      String(q.pin) !== pin ||
      $('#hdPin').attr('value') !== pin ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + pin ||
      String(q.mode) !== mode ||
      $('#hdMode').attr('value') !== upper(mode) ||
      line.length !== 1 ||
      !current ||
      (id && id !== pin) ||
      (site && site !== current) ||
      !/^\d{4}$/.test(y) ||
      $('#hdTaxYear').attr('value') !== y ||
      (prior || year || y) !== y ||
      q.taxyr?.[0] !== prior
    )
      throw invalidSourceRecord;
    if (!prior && (!year || key === required[0])) {
      primary = key
      year = y
    }
    id = pin
    site = current
    if (
      !$('div[id^="datalet_div"]').length &&
      !(
        ['oby', 'permits_summary', 'tax_by_authority'].includes(mode) &&
        /-- No Data --/.test($('.holder').text())
      )
    )
      throw invalidSourceRecord;
    const sections = {}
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
      if (sections[key] || (!prior && tables[key])) throw Error('Duplicate section ' + key)
      sections[key] = rows
      if (!prior) tables[key] = rows
    })
    if (mode === 'dek_profile') {
      const summary = Object.fromEntries(sections.DEK_PROFILE || [])
      const status = sections.DEK_PROF_C1
      if (
        summary['Tax Year'] !== y ||
        profiles.has(y) ||
        status?.length !== 2 ||
        !/^Total *Millage Rate$/.test(status[0][5])
      )
        throw invalidSourceRecord;
      profiles.set(y, {
        source: key,
        rate: number(status[1][5]),
        billing: sections.DEK_PROF_C6,
        assessed: number(sections.DEK_PROF_C7?.slice(-1)[0]?.[2]),
        district: summary['Tax District/Description'],
        code: Object.fromEntries(sections.DEK_PROF_C2_2 || []).Exemptions,
      })
      if (!prior)
        for (const opt of $('#DTLNavigator_ddTaxYear option').toArray()) {
          const other = $(opt).attr('value')
          if (other !== y && !captures.some((c) => c.name === 'dek-profile-' + other))
            throw invalidSourceRecord;
        }
    }
  }
  if (!id || !year) throw invalidSourceRecord;
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  // The right-hand parcel header supplies the situs street. The owner table gives mailing data only.
  await emit(
    'normalized_address',
    'normalized_address',
    {
      ...street(site),
      city_name: null,
      postal_code: null,
      plus_four_postal_code: null,
      state_code: 'GA',
      country_code: 'US',
      county_name: 'Clayton',
      route_number: null,
      unit_identifier: null,
    },
    primary,
  )
  async function property(extra = {}, ...sources) {
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: null,
        ...extra,
      },
      ...new Set([primary, ...sources]),
    )
    await link('property_has_address', 'property', 'normalized_address')
    // Required location relation. The header gives no survey or plat fields.
    await emit(
      'location',
      'location',
      { township: null, range: null, section: null, block: null },
      primary,
    )
    await link('property_has_location', 'property', 'location')
  }
  return { rows, fields, year: +year, property, id, site, profiles, emit, link, req, readCapture }
}
async function buildings(c) {
  const { id, site, emit, link, fields, rows } = c
  const home = fields('RESIDENTIAL')
  const year = number(home['Year Built']),
    area = number(home['Living Area'])
  if (
    home['Card #'] !== '1' ||
    home['% Complete'] !== '100%' ||
    number(home.Year) !== c.year ||
    !(area > 0) ||
    !(year > 0 && year <= c.year)
  )
    throw invalidSourceRecord;
  for (const key of ['Bedrooms', 'Full Baths', 'Half Baths']) {
    const count = number(home[key])
    if (count != null && (!Number.isInteger(count) || count < 0 || count > 100))
      throw Error('Ambiguous room count')
  }
  const land = fields('LAND_MAIN')
  if (number(land.Year) !== c.year || rows('LAND_SUMMARY').length !== 1)
    throw invalidSourceRecord;
  const permit = fields('PERMITS')
  const permits = rows('PERMITS_SUMMARY')
  if (permits.length > 1 || Boolean(permits.length) !== Boolean(permit['Permit #']))
    throw invalidSourceRecord;
  let detached = false
  if (permits.length) {
    const [num, , when, status] = permits[0]
    if (
      !num ||
      num !== permit['Permit #'] ||
      when !== permit['Permit Date'] ||
      status !== permit.Status ||
      upper(permit.Address) !== site
    )
      throw invalidSourceRecord;
    const closed = date(permit['Closed Date'])
    detached =
      permit['Permit Type'] === 'SINGLE FAMILY DETACHED' &&
      /^C - Closed Permit$/i.test(status) &&
      Number(closed?.slice(0, 4)) === year
    const type = upper(permit['Permit Type'])
    const improvement_type =
      type === 'SINGLE FAMILY DETACHED'
        ? 'ResidentialConstruction'
        : /ROOF/.test(type)
          ? 'Roofing'
          : /POOL/.test(type)
            ? 'PoolSpaInstallation'
            : null
    await emit(
      'property_improvement',
      'property_improvement',
      {
        permit_number: num,
        permit_issue_date: date(when),
        permit_close_date: closed,
        improvement_status: /^C - Closed Permit$/i.test(status)
          ? 'Completed'
          : /Cancel/i.test(status)
            ? 'Cancelled'
            : null,
        improvement_type,
        contractor_type: null,
        completion_date: null,
      },
      'permits_summary',
    )
  }
  const sources = ['residential', ...(detached ? ['permits_summary'] : [])]
  await c.property(
    {
      property_usage_type: 'Residential',
      build_status: 'Improved',
      property_structure_built_year: year,
      zoning: land.Zoning || null,
      ...(detached ? { structure_form: 'SingleFamilyDetached' } : {}),
    },
    ...sources,
    'land',
  )
  if (permits.length) await link('property_has_property_improvement', 'property', 'property_improvement')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'residential')
  await link('property_has_parcel', 'property', 'parcel')
  // The outbuilding card does not distinguish an attached from a detached garage.
  for (const [i, [, description, , , , , built, , , size]] of rows('OBY').entries()) {
    const name = 'file_oby_' + i
    await emit(
      'file',
      name,
      {
        name: [description, built, size && size + ' sq ft'].filter(Boolean).join(', '),
        original_url:
          root + '/Datalets/Datalet.aspx?mode=oby&UseSearch=no&pin=' + encodeURIComponent(id),
      },
      'oby',
    )
    await link('property_has_file', 'property', name)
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
    architectural_style_type: null,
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
  await emit('structure', 'structure', structure, ...sources)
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
        {
          ...layout,
          built_year: null,
          livable_area_sq_ft: null,
          space_type,
          space_type_index: '1.' + i,
        },
        'residential',
      )
      await link('property_has_layout', 'property', name)
      await link('layout_has_layout', 'layout', name)
    }
  }
}

// Tax Commissioner amounts are cycle bills including charges to date. Paid
// and due columns are neither additional taxes nor original assessments.
async function assessments({ year, rows, fields, emit, link, profiles }) {
  if (number(fields('DEK_PROFILE')['Tax Year']) !== year) throw invalidSourceRecord;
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
    const rate = profiles.get(y)?.rate
    if (rate != null) tax.millage_rate = rate
  }
  if (!cycles.size || !totals.has(String(year))) throw invalidSourceRecord;
  const bill = profiles.get(String(year)).billing
  const total = bill[bill.length - 1]
  if (
    !/^Total:?$/i.test(total[0]) ||
    Math.round(number(total[2]) * 100) !==
      [...totals.values()].reduce((n, t) => n + Math.round(t.yearly_tax_amount * 100), 0)
  )
    throw Error('Tax billing total mismatch')
  if (!rows('VALUE_HISTORY_MAIN').length || !rows('VALUE_HIST_ASMT').length)
    throw invalidSourceRecord;
  for (const [y, land, building, , total] of rows('VALUE_HISTORY_MAIN')) {
    const tax = entry(y)
    if (tax.property_market_value_amount !== undefined) throw invalidSourceRecord;
    tax.property_building_amount = number(building)
    if (land) tax.property_land_amount = number(land)
    if (total) tax.property_market_value_amount = number(total)
  }
  for (const [y, , , assessed] of rows('VALUE_HIST_ASMT')) {
    if (!assessed || entry(y).property_assessed_value_amount != null)
      throw Error('Duplicate or missing assessment')
    entry(y).property_assessed_value_amount = number(assessed)
  }
  for (const [y, profile] of profiles) {
    if (
      JSON.stringify(profile.billing) !== JSON.stringify(bill) ||
      !totals.has(y) ||
      (profile.assessed != null && profile.assessed !== totals.get(y).property_assessed_value_amount)
    )
      throw invalidSourceRecord;
  }
  for (const [y, tax] of totals) {
    const sources = []
    const profile = profiles.get(y)
    if (profile && profile.source !== 'dek-profile') sources.push(profile.source)
    if (tax.yearly_tax_amount != null) sources.push('dek_profile')
    if (tax.property_market_value_amount != null || tax.property_assessed_value_amount != null)
      sources.push('value_history_main')
    if (!sources.length) throw Error('Empty assessment')
    const name = 'tax_' + y
    await emit('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
  }
}
// Only published H1 and H5 categories. Neither implies a dollar amount.
function exemption(code) {
  return { H1: 'Homestead', H5: 'Wid/Vet/Dis' }[code]
}

async function districts({ profiles, emit, link }) {
  const districts = new Map()
  for (const [y, { source, code, district }] of profiles) {
    const label = district?.replace(/^\d+ - /, '')
    if (!label) continue
    const type =
      label === 'COUNTY FIRE'
        ? 'Fire District'
        : /^(FOREST PARK|JONESBORO|LOVEJOY|RIVERDALE|MORROW|LAKE CITY|MOUNTAIN VIEW)$/.test(label)
          ? 'Municipal'
          : null
    if (!districts.has(label)) districts.set(label, 'tax_jurisdiction_' + y)
    const name = districts.get(label)
    if (name === 'tax_jurisdiction_' + y)
      await emit('tax_jurisdiction', name, { jurisdiction_name: label, jurisdiction_type: type }, source)
    else
      await link(
        'tax_jurisdiction_has_source_http_request',
        name,
        'source_http_request_' + source.replace(/-/g, '_'),
      )
    await link('tax_has_tax_jurisdiction', 'tax_' + y, name)
    if (exemption(code)) {
      const ex = 'tax_exemption_' + y
      await emit('tax_exemption', ex, { exemption_type: exemption(code), tax_year: +y }, source)
      await link('tax_jurisdiction_has_tax_exemption', name, ex)
    }
  }
}
function person(name, surnameFirst = false) {
  const parts = upper(name).replace(/[.,]/g, '').split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts[parts.length - 1]]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts.some((p) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p)))
    return null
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
    const continuation =
      /^& /.test(second) && / (LLC|INC|CORP|LTD|LP)$/.test(second) && / & /.test(first)
    const names = continuation ? [first + ' ' + second] : [first, second].filter(Boolean)
    const supported = []
    for (const [j, owner] of names.entries()) {
      const type = /\b(LLC|INC|CORP|LTD|LP|COMPANY)\b/i.test(owner) ? 'company' : 'person'
      const value = type === 'company' ? { name: owner, sunbiz_document_number: null } : person(owner, true)
      if (value) supported.push({ type, name: type + '_owner_' + i + '_' + j, value })
    }
    if (!supported.length) continue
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
    for (const { type, name, value } of supported) {
      await emit(type, name, value, 'dek_profile')
      await link(type + '_has_property', name, 'property')
      if (hasMail) await link(type + '_has_mailing_address', name, mail)
    }
  }
}

// CSVSales includes separate instruments even when dates and consideration coincide.
async function transfers({ readCapture, req, fields, year, id, emit, link }) {
  const report = req('report'),
    download = req('transfers')
  const q = report.multiValueQueryString
  const token = download.multiValueQueryString.d
  const page = load(await readCapture('report'))
  if (
    report.url !== root + '/reports/ShowReport.aspx' ||
    String(q.parid) !== id ||
    String(q.taxyr) !== String(year) ||
    String(q.reportClass) !== 'CSVSales' ||
    download.url !== root + '/reports/showreport.aspx' ||
    String(download.multiValueQueryString.internal) !== 'csv' ||
    !/^[a-f0-9-]{36}$/i.test(String(token)) ||
    page('body').attr('onload') !== "window.location = 'showreport.aspx?internal=csv&d=" + token + "'"
  )
    throw invalidSourceRecord;
  const lines = (await readCapture('transfers')).trim().split(/\r?\n/)
  if (
    lines.shift() !== '"parid","sale_date","sale_price","sale_key","book","page","grantor","grantee"' ||
    !lines.length
  )
    throw Error('Missing Sales CSV')
  const seen = new Set()
  const sales = lines
    .map((line) => {
      const parts = line.match(/"(?:[^"]|"")*"/g)
      if (parts?.length !== 8 || parts.join(',') !== line) throw Error('Unrecognized transfer row')
      const [pin, when, amount, key, book, page, grantor, grantee] = parts.map((s) =>
        tidy(s.slice(1, -1).replace(/""/g, '"')),
      )
      const day = date(when.replace(/ 12:00:00 AM$/, ''))
      const price = number(amount)
      if (pin !== id || !day || !/^\d+$/.test(key) || seen.has(key) || price < 0)
        throw invalidSourceRecord;
      seen.add(key)
      return { day, price, key, book, page, grantor, grantee }
    })
    .sort((a, b) => (a.day === b.day ? b.key.localeCompare(a.key) : b.day.localeCompare(a.day)))
  const latest = fields('APPEAL_SALE_INFO')
  // The portal may leave the summary blank even with dated CSV instruments.
  // Keep ties ambiguous unless the supplied summary selects one instrument.
  if (!Object.prototype.hasOwnProperty.call(latest, 'Latest Sale Date')) throw invalidSourceRecord
  const day = date(latest['Latest Sale Date'])
  const price = number(latest['Sale Price'])
  const newest = sales[0].day
  if (day && day !== newest) throw invalidSourceRecord
  const matches = sales.filter((s) => s.day === newest && (price === null || s.price === price))
  if (matches.length !== 1) throw invalidSourceRecord
  const latestIndex = sales.indexOf(matches[0])
  if (latestIndex > 0) sales.unshift(...sales.splice(latestIndex, 1))
  await emit(
    'file',
    'file',
    {
      name: 'Clayton County Sales ' + id,
      original_url:
        report.url +
        '?reportClass=CSVSales&parid=' +
        encodeURIComponent(id) +
        '&taxyr=' +
        year +
        '&jur=000&internal=',
    },
    'report',
    'transfers',
  )
  await link('property_has_file', 'property', 'file')
  for (const [i, s] of sales.entries()) {
    const name = 'sales_history_' + s.key
    const facts = { ownership_transfer_date: s.day }
    if (s.price !== null) facts.purchase_price_amount = s.price
    await emit(
      'sales_history',
      name,
      facts,
      'transfers',
      ...(i === 0 && day ? ['residential'] : []),
    )

    await link('property_has_sales_history', 'property', name)
    if (s.book || s.page) {
      const deed = 'deed_' + s.key
      await emit(
        'deed',
        deed,
        { ...(s.book ? { book: s.book } : {}), ...(s.page ? { page: s.page } : {}) },
        'transfers',
      )
      await link('sales_history_has_deed', name, deed)
      await link('deed_has_file', deed, 'file')
    }
    // These links describe participation. Only the current-owner table establishes current ownership.
    for (const [role, party] of [
      ['grantor', s.grantor],
      ['grantee', s.grantee],
    ]) {
      if (!party) continue
      const company = /\b(LLC|INC|CORP|LTD|LP|BANK|COMPANY|INVESTMENT)\.?$/i.test(party)
      if (
        !company &&
        (/\b(OR|AND|SECRETARY|ESTATE|TRUST|ET AL)\b|&/.test(party) ||
          !/^[A-Z'-]+ [A-Z'-]+(?: [A-Z'-]+){0,2}$/.test(party))
      )
        continue
      const type = company ? 'company' : 'person'
      const who = type + '_' + role + '_' + s.key
      const value = company ? { name: party, sunbiz_document_number: null } : person(party, true)
      if (!value) continue
      await emit(type, who, value, 'transfers')
      await link('sales_history_has_' + type, name, who)
    }
  }
}

async function mapPreparedRecord(ctx) {
  const c = await cards(ctx)
  await buildings(c)
  await owners(c)
  const appraisal = c.rows('VALUE_HISTORY_MAIN').find((row) => +row[0] === c.year)
  const current = c.fields('RESIDENTIAL_ASMT')
  if (
    !appraisal ||
    ['Land FMV', 'Improvement - FMV', 'Total - FMV'].some(
      (key, i) => number(current[key]) !== number(appraisal[[1, 2, 4][i]]),
    )
  )
    throw Error('Conflicting residential appraisal')
  await assessments(c)
  await districts(c)
  await transfers(c)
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
