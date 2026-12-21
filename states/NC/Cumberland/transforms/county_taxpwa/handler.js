import { load } from 'cheerio'
const base = 'https://taxpwa.co.cumberland.nc.us/camapwa/'
const header = '#ctl00_PageHeader1_'
const content = '#ctl00_ContentPlaceHolder1_'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const pin = /^\d{4}-\d{2}-\d{4}$/
function one($, selector) {
  const match = $(selector)
  if (match.length !== 1) throw Error('Missing or duplicate ' + selector)
  return match
}
function situs(line) {
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|DR|RD|AVE|LN|CT|CIR|BLVD|PL|WAY|TRL|HWY|PKWY|TER|LOOP|RUN|PT|PATH)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|NONE|NULL|N A|NA|NO ADDRESS|NO SITUS|NO SITE|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNAVAILABLE|UNDETERMINED|UNDEVELOPED|TAX PARCEL|UNADDRESSED|TEMPORARY|UNDESIGNATED|TO BE DETERMINED|VARIOUS|UNDEFINED|TBD|TBA|PENDING|MULTIPLE|ADDRESS|UNIT|APT|STE|SUITE|LOT|BLOCK)\b/.test(
      m[3],
    ) ||
    /^(?:[A-Z]|\d+) /.test(m[3]) ||
    /\b\d+\b/.test(m[3]) ||
    (m[6] && /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|-+)$/.test(m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    county_name: 'Cumberland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function identify($, id, name, prior) {
  const field = (k) => clean(one($, header + k).text())
  const pk = one($, header + 'hdnParcelPk').attr('value')
  const site = field('LocationAddressLabelInfo')
  const legal = field('PropertyDescriptionLabelInfo')
  const year = field('TaxYear')
  const owner = field('DetailsView1')
  const reid = field('ReidLabelInfo')
  const titles = {
    parcel: 'PROPERTY SUMMARY',
    building: 'BUILDING SUMMARY',
    deeds: 'OWNERSHIP HISTORY',
    land: 'LAND SUMMARY',
  }
  if (
    !pin.test(id) ||
    field('PinLabelInfo') !== id ||
    !/^[1-9]\d*$/.test(pk) ||
    reid !== id.replace(/-/g, '') + '000' ||
    !/^20\d\d$/.test(year) ||
    field('PageTitleLabel') !== titles[name] ||
    !legal ||
    !site ||
    !owner ||
    (prior &&
      (prior.pk !== pk ||
        prior.year !== year ||
        prior.site !== site ||
        prior.legal !== legal ||
        prior.owner !== owner))
  )
    throw invalidSourceRecord;
  const address = situs(site)
  if (
    name === 'building' &&
    (clean(one($, content + 'DetailsView1').text()) !== site ||
      clean(one($, content + 'TotalBldgCard').text()) !== '1')
  )
    throw invalidSourceRecord;
  return { pk, site, legal, year, owner, address }
}
function paths($, pk) {
  const pages = {
    building: ['Buildings', 'BuildingDetails.aspx?PARCELPK=' + pk + '&BldgCardNum=1&SectionNum=1'],
    land: ['Land', 'LandDetails.aspx?PARCELPK=' + pk],
    deeds: ['Deeds', 'DeedDetails.aspx?PARCELPK=' + pk],
  }
  for (const [name, [tab, path]] of Object.entries(pages)) {
    if (one($, header + tab + 'HyperLink').attr('href') !== path)
      throw Error('Unverified ' + name + ' link')
  }
  return Object.entries(pages).map(([name, [, path]]) => [name, path])
}
const value = ($, key) => clean(one($, content + key).text())
function number(text) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
    throw Error('Invalid numeric evidence: ' + text)
  return Number(text.replace(/[$,]/g, ''))
}
function grid($, n, count) {
  const rows = one($, content + 'GridView' + n)
    .find('tr')
    .toArray()
  if (!rows.length || $(rows.shift()).children('th').length !== count)
    throw invalidSourceRecord;
  return rows.map((row) => {
    const cells = $(row).children('td').toArray()
    if (cells.length !== count || $(row).find('table').length)
      throw invalidSourceRecord;
    return cells.map((cell) => clean($(cell).text()))
  })
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const source = (name) => 'source_http_request_' + name
  const evidence = (type, name, page) => link(type + '_has_source_http_request', name, source(page))
  async function put(type, data, page = 'parcel', name = type) {
    await writeJson(name, data)
    await evidence(type, name, page)
    return name
  }
  const $ = load(await readCapture('parcel'))
  const id = clean(one($, header + 'PinLabelInfo').text())
  const info = identify($, id, 'parcel')
  const expected = [['parcel', 'PropertySummary.aspx?PIN=' + id.replace(/-/g, '')], ...paths($, info.pk)]
  if (
    caps.length !== expected.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  for (const [name, path] of expected) {
    const [url, query] = path.split('?')
    const req = caps.find((c) => c.name === name)?.request
    const parts = query.split('&')
    const params = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + url ||
      !params ||
      Object.keys(params).length !== parts.length ||
      parts.some((pair) => {
        const [k, v] = pair.split('=')
        return !Array.isArray(params[k]) || params[k].length !== 1 || params[k][0] !== v
      })
    )
      throw Error('Unexpected parcel request ' + name)
    const doc = name === 'parcel' ? $ : load(await readCapture(name))
    identify(doc, id, name, info)
    pages[name] = doc
    await writeJson(source(name), req)
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name])
    await put(
      'file',
      {
        name: 'Cumberland County ' + clean(one(doc, header + 'PageTitleLabel').text()) + ' ' + id,
        original_url: base + path,
      },
      name,
      'file_' + name,
    )
  }
  // The administrative City field identifies the municipality. The postal locality
  // in the owner's mailing block is not part of Location Address.
  const admin = (i) => value($, 'DetailsView5_Label' + i)
  const city = admin(3)
  if (city && !/^(NONE|COUNTY|UNINCORPORATED|N\/A|UNKNOWN)$/.test(city))
    info.address.municipality_name = city
  await put('normalized_address', info.address)

  const { legal } = info
  const block = /(?:^| )BL:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  const lot = /(?:^| )LO:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  if (lot || block) {
    await put('location', { lot, block, township: null, section: null, range: null })
  }
  const buildings = number(value($, 'DetailsView7_totalBldgsLbl'))
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: buildings ? 'Building' : 'LandParcel',
  }
  if (/^R\d+-RES$/.test(admin(6))) property.property_usage_type = 'Residential'
  const subdivision = /^([^:]+) LO:/.exec(legal)?.[1]
  if (subdivision) property.subdivision = subdivision
  const units = number(value($, 'DetailsView7_Label100'))
  if (units > 0) property.number_of_units = units
  async function saveProperty() {
    await put('property', property)
    await link('property_has_address', 'property', 'normalized_address')
    if (lot || block) await link('property_has_location', 'property', 'location')
    for (const name of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + name)
  }
  return { $, pages, admin, info, id, buildings, property, link, evidence, put, saveProperty }
}

function building(ctx) {
  const {
    $,
    pages: { building: b },
    property,
    info,
  } = ctx
  const field = (i) => value(b, 'DetailsView3_Label' + i)
  const total = (k) => number(value($, 'DetailsView8_' + k))
  // Several spans in this table share the same HTML id. Use the printed row labels.
  function amount(label) {
    const matches = one(b, content + 'DetailsView7')
      .find('tr')
      .toArray()
      .filter((row) => clean(b(row).children('td').first().text()) === label)
    if (matches.length !== 1) throw Error('Invalid building field ' + label)
    return number(b(matches[0]).children('td').last().text().trim())
  }
  const year = number(value(b, 'DetailsView4_Label1'))
  const effective = number(value(b, 'DetailsView5_Label1'))
  const size = number(field(3))
  const assessed = number(value(b, 'lblTotalValueAssessed'))
  const land = number(value(b, 'lblLandValueAssessed'))
  const building = amount('BUILDING VALUE')
  const misc = value($, 'DetailsView8_TotalOutBldgValueAssessed')
  if (
    ctx.buildings !== 1 ||
    !/^R\d+-/.test(field(1)) ||
    field(1) !== value(b, 'DetailsView2') ||
    amount('PERCENTAGE COMPLETE') !== 100 ||
    !size ||
    size !== number(value($, 'DetailsView7_Label4')) ||
    ![year, effective].every((v) => Number.isInteger(v) && v > 1753 && v <= Number(info.year) + 1) ||
    building !== total('TotalBldgValueAssessed') ||
    building + (misc ? number(misc) : 0) !== amount('TOTAL IMPROVEMENT VALUE') ||
    land !== total('TotalLandValueAssessed') ||
    assessed !==
      number(clean(one($, '[id^="ctl00_ContentPlaceHolder1_DetailsView8_TotalAppraisedValue"]').text()))
  )
    throw invalidSourceRecord;
  property.property_structure_built_year = year
  property.property_effective_built_year = effective
  property.build_status = 'Improved'
  if (field(1) === 'R1-SINGLE-FAMILY-RES' && !property.number_of_units) property.number_of_units = 1
  if (field(1) === 'R5-TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  const tax = {
    tax_year: Number(info.year),
    property_assessed_value_amount: assessed,
    property_land_amount: land,
    property_building_amount: building,
    property_taxable_value_amount: number(value($, 'DetailsView10_txtTotalPropValue')),
    building_depreciated_value_amount: amount('TOTAL DEPRECIATED VALUE'),
    building_replacement_cost_amount: amount('TOTAL ADJUSTED REPLACEMENT COST NEW'),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  return { field, size, year, tax }
}
async function assessment(ctx, tax) {
  const { put, link, evidence, property } = ctx
  await ctx.saveProperty()
  await evidence('property', 'property', 'building')
  await put('tax', tax)
  await evidence('tax', 'tax', 'building')
  await link('property_has_tax', 'property', 'tax')
}

function fullDate(raw) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
  if (!m) throw Error('No full deed date')
  const date = m[3] + '-' + m[1] + '-' + m[2]
  if (
    date <= '1900-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  return date
}
function history({ $, pages: { deeds }, info }) {
  const summary = (i) => value($, 'DetailsView6_Label' + i)
  const rows = grid(deeds, 1, 9)
  const kinds = {
    'WD-WARRANTY DEED': 'Warranty Deed',
    'TD-TRUSTEES DEED': "Trustee's Deed",
    'CD-CORRECTIVE DEED': 'Correction Deed',
    'DE-DEED': 'Miscellaneous',
    'QC-QUIT CLAIM DEED': 'Quitclaim Deed',
    'SW-SPECIAL WARRANTY DEED': 'Special Warranty Deed',
  }
  const seen = new Set()
  const records = rows.map(([position, names, type, pct, stamps, price, book, page, date], i) => {
    const key = book + '/' + page
    const owners = names.split('/').map(clean)
    if (
      position !== (i ? i + ' BACK' : 'CURRENT') ||
      seen.has(key) ||
      !/^\d+\/\d+$/.test(key) ||
      !Object.hasOwn(kinds, type) ||
      owners.some((v) => !v) ||
      (!i &&
        (date !== summary(1) ||
          book !== summary(2) ||
          page !== summary(3) ||
          number(stamps) !== number(summary(4)) ||
          owners.join(';') !== info.owner.replace(/; */g, ';')))
    )
      throw invalidSourceRecord;
    seen.add(key)
    const amount = number(price)
    const correction = type === 'CD-CORRECTIVE DEED'
    if (correction && amount) throw invalidSourceRecord;
    return {
      owners,
      correction,
      deed: { book, page, deed_type: kinds[type] },
      sale: {
        ownership_transfer_date: fullDate(date),
        ...(amount ? { purchase_price_amount: amount } : {}),
      },
    }
  })
  if (!records.length) throw Error('No ownership records')
  for (let i = 1; i < records.length; i++)
    if (records[i].sale.ownership_transfer_date > records[i - 1].sale.ownership_transfer_date)
      throw invalidSourceRecord;
  // Reconcile the latest package and land transfers without treating the
  // same dated sale in the summary and deed table as two different sales.
  for (const k of [5, 7]) {
    const date = summary(k),
      amount = summary(k + 1)
    if (!date && !amount) continue
    const iso = fullDate(date)
    const price = amount ? number(amount) : 0
    const matches = records.filter((r) => !r.correction && r.sale.ownership_transfer_date === iso)
    if (!matches.length) {
      records.push({
        sale: { ownership_transfer_date: iso, ...(price ? { purchase_price_amount: price } : {}) },
        owners: [],
      })
    } else if (price && !matches.some((r) => r.sale.purchase_price_amount === price)) {
      if (matches.length !== 1 || matches[0].sale.purchase_price_amount)
        throw invalidSourceRecord;
      matches[0].sale.purchase_price_amount = price
      matches[0].summary = true
    }
  }
  return records
}

const blanks = (fields) => Object.fromEntries(fields.split(' ').map((k) => [k, null]))
function party(raw) {
  if (/\b(?:INC|LLC|CORP|LLP|LTD)\.?$/.test(raw))
    return ['company', { name: raw, sunbiz_document_number: null }]
  const name = raw.replace(/ TRUSTEE$/, '')
  const suffix = / (JR|SR|II|III|IV)$/.exec(name)
  const m = /^([A-Z][A-Z' -]*), ([A-Z][A-Z'-]*)(?: ([A-Z][A-Z' -]*))?$/.exec(
    suffix ? name.slice(0, suffix.index) : name,
  )
  if (!m || /\b(?:TRUST|ESTATE|ET AL|HEIRS|TRUSTEES|LIFE EST)\b/.test(name))
    throw Error('Ambiguous owner')
  const title = (s) => (s ? s.toLowerCase().replace(/(^|[- '])[a-z]/g, (v) => v.toUpperCase()) : null)
  return [
    'person',
    {
      first_name: title(m[2]),
      last_name: title(m[1]),
      middle_name: title(m[3]),
      suffix_name: { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[suffix?.[1]] || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
async function ownership(ctx) {
  const { put, link, $, evidence } = ctx
  const owners = new Map()
  // Only link the separate mailing block to the current owner(s).
  const mail = (k) => clean(one($, header + 'DetailsView4_' + k).text())
  const street = mail('Mail1')
    .replace(/ AVENUE$/, ' AVE')
    .replace(/ ROAD$/, ' RD')
    .replace(/ DRIVE$/, ' DR')
    .replace(/ STREET$/, ' ST')
  let mailing
  if (
    !mail('Mail2') &&
    mail('Label1') === 'NC' &&
    /^(?!00000|99999)\d{5}$/.test(mail('Label2')) &&
    /^[A-Z][A-Z '-]+$/.test(mail('City')) &&
    !/^(UNKNOWN|NONE|NULL|TBD)$/.test(mail('City')) &&
    /^[1-9]\d* .+ (DR|RD|AVE|LN|CT|ST|PL|WAY|CIR)$/.test(street)
  ) {
    const address = situs(street)
    delete address.county_name
    address.city_name = mail('City')
    address.postal_code = mail('Label2')
    mailing = await put('normalized_address', address, 'parcel', 'normalized_address_mail')
  }
  for (const [i, t] of history(ctx).entries()) {
    let deed, sale
    if (t.deed) {
      deed = await put('deed', t.deed, 'deeds', 'deed_' + i)
      await link('deed_has_file', deed, 'file_deeds')
    }
    if (!t.correction) {
      sale = await put('sales_history', t.sale, deed ? 'deeds' : 'parcel', 'sales_history_' + i)
      if (t.summary) await evidence('sales_history', sale, 'parcel')
      await link('property_has_sales_history', 'property', sale)
      if (deed) await link('sales_history_has_deed', sale, deed)
    }
    if (!sale && i) continue
    for (const raw of t.owners) {
      const [type, person] = party(raw)
      const key = JSON.stringify(person)
      if (!owners.has(key)) owners.set(key, await put(type, person, 'deeds', type + '_' + owners.size))
      const owner = owners.get(key)
      if (!i) {
        await evidence(type, owner, 'parcel')
        await link(type + '_has_property', owner, 'property')
        if (mailing) await link(type + '_has_mailing_address', owner, mailing)
      }
      if (sale) await link('sales_history_has_' + type, sale, owner)
    }
  }
}
async function spaces({ pages: { building: b }, put, link }, { field, size, year }) {
  const additions = grid(b, 1, 4)
  if (additions.length !== number(value(b, 'DetailsView4_Label2'))) throw Error('Incomplete additions')
  const upper = additions.filter((row) => row[2] === 'USF').reduce((sum, row) => sum + number(row[3]), 0)
  const main = number(field(19))
  const floor = clean(b(content + 'DetailsView3_Label13').text())
  const structure = {
    ...blanks(
      'architectural_style_type attachment_type exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_condition roof_age_years gutters_material gutters_condition foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),
    number_of_buildings: 1,
    number_of_stories: number(field(4)),
    exterior_wall_material_primary:
      {
        '11-BRICK-VENEER': 'Brick',
        '05-DELUX-WOOD-SIDING': 'Wood Siding',
        '04-VINYL-SIDING': 'Vinyl Siding',
      }[field(7)] || null,
    flooring_material_primary: floor === '12-CARPET' ? 'Carpet' : null,
    roof_design_type: { '02-GABLE': 'Gable' }[field(16)] || null,
    roof_material_type: field(15) === '03-COMP SHINGLE' ? 'Composition' : null,
    finished_base_area: main + upper === size ? main : null,
    finished_upper_story_area: upper || null,
  }
  await put('structure', structure, 'building')
  await put(
    'utility',
    {
      ...blanks(
        'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
      ),
      plumbing_fixture_count: number(field(11)),
    },
    'building',
  )
  let index = 0
  async function space(type, finished, exterior, area = null, extra = {}) {
    index++
    const name = await put(
      'layout',
      {
        ...blanks(
          'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
        ),
        space_type: type,
        space_type_index: String(index),
        building_number: 1,
        is_finished: finished,
        is_exterior: exterior,
        size_square_feet: area,
        ...extra,
      },
      'building',
      index === 1 ? 'layout' : 'layout_' + index,
    )
    await link('property_has_layout', 'property', name)
    if (index > 1) await link('layout_has_layout', 'layout', name)
  }
  await space('Building', true, false, null, {
    built_year: year,
    livable_area_sq_ft: size,
    flooring_material_type: { '09-HARDWD-PARQUE': 'Wood', '12-CARPET': 'Carpet' }[floor] || null,
  })
  for (const type of ['structure', 'utility']) {
    await link('property_has_' + type, 'property', type)
    await link('layout_has_' + type, 'layout', type)
  }
  for (const [n, label] of [
    [12, 'Bedroom'],
    [34, 'Full Bathroom'],
    [35, 'Half Bathroom / Powder Room'],
  ]) {
    const count = number(field(n))
    if (!Number.isInteger(count) || count > 100) throw Error('Invalid room count')
    for (let i = 0; i < count; i++) await space(label, true, false)
  }
  const codes = {
    SPF: ['Screened Porch', true, true],
    OPF: ['Open Porch', true, true],
    GRU: ['Attached Garage', false, false],
    GRF: ['Attached Garage', true, false],
    WDK: ['Deck', true, true],
    USF: ['Floor', true, false],
    ATS: ['Attic', false, false],
  }
  for (const [, label, code, area] of additions) {
    // The schema has no general utility room type. Do not call it a closet.
    if (code === 'UTU' || code === 'UTF') {
      await space(null, code === 'UTF', false, number(area))
      continue
    }
    if (!codes[code]) throw Error('Unmapped building addition ' + label)
    await space(...codes[code], number(area))
  }
  if (b(content + 'GridView2').length) {
    for (const [units, desc, item, , built] of grid(b, 2, 7)) {
      const m = /^(\d+)X(\d+)$/.exec(units)
      const type = { STOOP: 'Stoop', 'CONCRETE PATIO': 'Patio' }[item]
      if (!type || !m || desc !== 'DIMENSIONS') throw Error('Unmapped miscellaneous improvement')
      await space(type, true, true, Number(m[1]) * Number(m[2]), { built_year: number(built) })
    }
  }
}
async function mapPreparedRecord(helpers) {
  const ctx = await context(helpers)
  const {
    pages: { land },
    admin,
    property,
    id,
    put,
    link,
    evidence,
  } = ctx
  const b = building(ctx)
  if (
    value(land, 'lblLandClass') !== admin(6) ||
    number(value(land, 'lbltotalLandValueAssessed')) !== b.tax.property_land_amount
  )
    throw invalidSourceRecord;
  const zones = new Set(
    grid(land, 2, 8)
      .map((row) => row[0])
      .filter(Boolean),
  )
  if (zones.size === 1) property.zoning = [...zones][0]
  await assessment(ctx, b.tax)
  await evidence('property', 'property', 'land')
  await evidence('tax', 'tax', 'land')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = number(admin(12))
  if (acres > 0) {
    await put('lot', {
      ...blanks(
        'lot_length_feet lot_width_feet landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const jurisdictions = [
    ['Cumberland', 'County'],
    [ctx.info.address.municipality_name, 'Municipal'],
    [admin(4), 'Fire District'],
    [admin(8), 'Special District'],
  ]
  for (const [i, [name, type]] of jurisdictions.entries()) {
    if (!name || name === 'NONE') continue
    const key = await put(
      'tax_jurisdiction',
      { jurisdiction_name: name, jurisdiction_type: type },
      'parcel',
      'tax_jurisdiction_' + i,
    )
    await link('tax_has_tax_jurisdiction', 'tax', key)
  }
  await ownership(ctx)
  await spaces(ctx, b)
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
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
