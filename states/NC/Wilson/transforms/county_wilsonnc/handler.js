const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    /^99999/.test(part[1]) ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint = 'https://wilsonnc.devnetwedge.com/parcel/view/'
function physical(raw) {
  const m = /^(.+) NC(?: (\d{5}(?:-\d{4})?))?$/.exec(clean(raw))
  if (!m) throw Error('Missing physical address')
  const words = m[1].split(' '),
    possibilities = []
  for (let i = 2; i <= words.length; i++) {
    try {
      possibilities.push(street(words.slice(0, i).join(' '), words.slice(i).join(' '), m[2]))
    } catch {}
  }
  if (possibilities.length !== 1) throw Error('Ambiguous physical address')
  return possibilities[0]
}
function overview($, id) {
  const box = $('#Overview2')
  function label(key) {
    const e = box.find('.inner-label').filter((_, x) => clean($(x).text()) === key)
    if (e.length !== 1) throw Error('Missing or duplicate ' + key)
    return e.next()
  }
  const text = (k) => clean(label(k).text())
  const year = clean(label('TAX YEAR').children('span').text())
  if (
    !/^(?!0000|9999)\d{13}$/.test(id) ||
    text('PARCEL NUMBER') !== id.slice(0, 10) + '.' + id.slice(10) ||
    !/^20\d\d$/.test(year) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    !clean($('body').text()).includes('WILSON COUNTY PROPERTY TAX INQUIRY')
  )
    throw invalidSourceRecord;
  const years = box
    .find('.tax-year-dropdown a')
    .toArray()
    .map((x) => {
      const m = /^TAX YEAR (20\d\d)$/.exec(clean($(x).text()))
      if (!m || $(x).attr('href') !== '/parcel/view/' + id + '/' + m[1])
        throw invalidSourceRecord;
      return m[1]
    })
  if (new Set(years).size !== years.length) throw invalidSourceRecord;
  return { year, text, years, site: physical(text('PHYSICAL ADDRESS')) }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !/^\d{13}$/.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x.replace(/[-.]/g, '') !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

import { load } from 'cheerio'
function cells($, table, headers) {
  const get = (tr, tag) =>
    $(tr)
      .children(tag)
      .toArray()
      .map((td) => clean($(td).text()))
  const rows = table.find('tbody tr').toArray()
  if (!rows.length) return []
  if (table.length !== 1 || get(table.find('thead tr').first(), 'th').join('|') !== headers)
    throw Error('Changed table ' + headers)
  return rows.map((tr) => {
    const values = get(tr, 'td')
    if (headers.startsWith('BOOK & PAGE|'))
      values[4] = $(tr).children('td').eq(4).text().split(/\r?\n/).map(clean).filter(Boolean).join(';')
    if (
      headers.startsWith('LEGAL DESCRIPTION|') &&
      values.length === 1 &&
      $(tr).children('td').attr('colspan') === '6'
    )
      return [...values, '', '', '', '', '']
    if (values.length !== headers.split('|').length) throw Error('Incomplete ' + headers)
    return values
  })
}
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) throw Error('Invalid amount ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
async function record(helpers) {
  const { caps, link, put, cite, verify, finish } = context(helpers)
  const req = caps.find((c) => c.name === 'parcel')?.request
  if (!req?.url.startsWith(endpoint)) throw Error('Unexpected property page')
  const id = req.url.slice(endpoint.length).split('/')[0]
  verify(id)
  async function read(name) {
    const request = caps.find((c) => c.name === name)?.request
    if (request?.method !== 'GET' || Object.keys(request.multiValueQueryString || {}).length)
      throw Error('Invalid roll request')
    const $ = load(await helpers.readCapture(name))
    const info = overview($, id)
    if (
      request.url !== endpoint + id + '/' + info.year &&
      !(name === 'parcel' && request.url === endpoint + id)
    )
      throw invalidSourceRecord;
    return { $, ...info }
  }
  const main = await read('parcel')
  const { $, text, site } = main
  const pin = text('PARCEL NUMBER').replace(/^(\d{4})(\d{2})(\d{4})/, '$1-$2-$3')
  const legal = cells(
    $,
    $('#Legal2 table'),
    'LEGAL DESCRIPTION|SUBDIVISION NAME|BLOCK|LOT|PLAT BOOK|PLAT PAGE',
  )
  const description =
    legal
      .map((r) => r[0])
      .filter(Boolean)
      .join(' ') || null
  const zones = [
    ...new Set(
      cells($, $('#Zoning1 table'), 'CODE|CLASSIFICATION')
        .map((r) => r[0])
        .filter(Boolean),
    ),
  ]
  const buildings = $('[id^="Structures1"]')
    .toArray()
    .map((e) => {
      const table = $(e).find('table').first()
      if (!table.length) return null
      const headings = table
        .find('thead th')
        .toArray()
        .map((x) => clean($(x).text()))
        .join('|')
      if (!/^PROPERTY CLASS\|DESCRIPTION\|TOTAL FINISHED AREA(?:\|YEAR BUILT)?$/.test(headings))
        throw invalidSourceRecord;
      const rows = cells($, table, headings)
      if (rows.length !== 1) throw invalidSourceRecord;
      const [kind, name, area, year] = rows[0]
      return {
        kind,
        name,
        area: area ? amount(area) : null,
        year: /^(?:1[6-9]|20)\d\d$/.test(year) ? +year : null,
        details: clean($(e).text()),
      }
    })
    .filter(Boolean)
  const primary = buildings.filter((b) => !/^OUTBUILDINGS/.test(b.name))
  const property = {
    parcel_identifier: pin,
    property_type: buildings.length ? 'Building' : 'LandParcel',
    property_legal_description_text: description,
  }
  if (zones.length) property.zoning = zones.join(', ')
  if (legal.length === 1 && legal[0][1]) property.subdivision = legal[0][1]
  const kinds = [...new Set(primary.map((b) => b.kind.split(' - ')[1]))]
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[kinds.length === 1 ? kinds[0] : !kinds.length ? text('CLASS').split(' - ')[1] : '']
  if (usage) property.property_usage_type = usage
  if (buildings.length) property.build_status = 'Improved'
  if (primary.length === 1) {
    const b = primary[0]
    if (b.year) property.property_structure_built_year = b.year
    if (b.name === 'MH-DOUBLE WIDE') {
      property.property_type = 'ManufacturedHome'
      property.structure_form = 'ManufacturedHousingMultiWide'
    }
    if (b.name === 'MODULAR') property.structure_form = 'Modular'
    if (/^SFR-/.test(b.name)) {
      property.property_type = 'SingleFamily'
      property.number_of_units = 1
    }
    if (b.area > 0 && usage === 'Residential') {
      property.livable_floor_area = String(b.area)
      const conditioned = /FORCED HOT AIR W\/ AC ([\d,]+) SQUARE FT/.exec(b.details)
      if (conditioned && amount(conditioned[1]) === b.area) property.area_under_air = String(b.area)
    }
  }
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lotNumber = legal.length === 1 && (legal[0][3] || /^LOT ([A-Z0-9-]+)\b/.exec(description)?.[1])
  {
    await put('location', {
      lot: lotNumber || null,
      block: legal.length === 1 ? legal[0][2] || null : null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
  }

  return { main, read, link, put, cite, finish, pin, primary, property }
}
function transfers($, property) {
  const rows = cells($, $('#SalesHistory2 table'), 'BOOK & PAGE|SALE TYPE|SALE DATE|SOLD BY|SOLD TO|PRICE')
  const events = []
  for (const [ref, kind, date, seller, buyer, price] of rows) {
    if (/^(PARCEL SPLIT-CONVERTED|SPLIT|COMBINE|COMBINATION|MERGE|PLAT)$/.test(kind)) continue
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!match) throw Error('Missing transfer date')
    const day = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
    if (day <= '1900-01-01' || new Date(day).toISOString().slice(0, 10) !== day)
      throw invalidSourceRecord;
    const data = { ownership_transfer_date: day }
    const value = price ? amount(price) : null
    // A split, unallocated package or repeated reference cannot supply a parcel price.
    const description = [property.property_legal_description_text, kind, seller, buyer].join(' ')
    if (
      value > 0 &&
      /DEED/.test(kind) &&
      !/RELEASE|CORRECTION/.test(kind) &&
      /^\d+ \d+$/.test(ref) &&
      rows.filter((r) => r[0] === ref).length === 1 &&
      !/\b(?:LOTS|TRACTS|PARCELS|MULTI|MULTIPLE|PARTIAL|COMBINED|BULK|PACKAGE|ET AL PINS)\b|MULTI[- ]?PARCEL/i.test(
        description,
      )
    )
      data.purchase_price_amount = value
    events.push({ data, ref, kind, buyer })
  }
  return events.sort((a, b) => b.data.ownership_transfer_date.localeCompare(a.data.ownership_transfer_date))
}
function marketRows($) {
  const map = new Map()
  for (const [year, land, building, total] of cells(
    $,
    $('#CamaTotalValue1 table'),
    'YEAR|MARKET LAND|MARKET BUILDING|MARKET TOTAL',
  )) {
    if (!/^20\d\d$/.test(year) || map.has(year) || amount(land) + amount(building) !== amount(total))
      throw invalidSourceRecord;
    map.set(year, {
      tax_year: +year,
      property_land_amount: amount(land),
      property_building_amount: amount(building),
      property_market_value_amount: amount(total),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
  }
  return map
}
function annual(info, markets) {
  const { $, text, year } = info
  const row = markets.get(year) || {
    tax_year: +year,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const market = amount(text('FULL MARKET VALUE')),
    assessed = amount(text('ASSESSED VALUE')),
    exempt = amount(text('EXEMPTION/EXCLUSION')),
    deferred = amount(text('DEFERRED'))
  // The market table rounds the components separately to hundreds. The
  // overview supplies exact full market and assessed dollar amounts.
  if (row.property_market_value_amount != null && Math.abs(market - row.property_market_value_amount) > 100)
    throw invalidSourceRecord;
  if (market - deferred - exempt !== assessed && !(text('CLASS') === 'F - FULLY EXEMPT' && assessed === 0))
    throw Error('Conflicting assessment')
  const billed = $('#Billing1 tbody tr').filter((_, x) => clean($(x).children('th').text()) === 'TAX BILLED')
  if (billed.length !== 1) throw Error('Missing annual levy')
  const levy = amount(clean(billed.children('td').text()))
  const rate = amount(text('TAX RATE'))
  if (rate > 0 && assessed > 0 && Math.abs((assessed * rate) / 100 - levy) < 0.03)
    row.millage_rate = Number((rate * 10).toFixed(6))
  Object.assign(row, {
    property_market_value_amount: market,
    property_assessed_value_amount: assessed,
    property_exemption_amount: exempt,
    yearly_tax_amount: levy,
  })
  const districts = []
  for (const tr of $('#taxing-bodies-table tbody tr').toArray()) {
    const t = $(tr)
      .children('td')
      .toArray()
      .map((x) => clean($(x).text()))
    if (t[0] === 'TOTAL' || !t[0] || !amount(t[1])) continue
    const type =
      t[0] === 'COUNTY OF WILSON'
        ? 'County'
        : /FIRE DIST| FD$/.test(t[0])
          ? 'Fire District'
          : /^(?:CITY|TOWN) OF /.test(t[0])
            ? 'Municipal'
            : null
    districts.push([t[0], type])
  }
  return { row, districts }
}
function lot(acres, area) {
  return {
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
    lot_size_acre: acres > 0 ? acres : null,
    lot_area_sqft: area > 0 ? Math.round(area) : null,
    lot_type:
      acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
  }
}

function ownerParty(raw) {
  const name = clean(raw).replace(/,$/, '')
  if (!name || /;|\b(?:TRUST|TRUSTEE|HEIRS|ETAL|ESTATE|ET ALS?|UNKNOWN|UNASSIGNED|ETUX|AND)\b/.test(name))
    return
  if (
    /\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)$/.test(name) &&
    !/, /.test(name.replace(/, (LLC|INC)$/, ' $1'))
  )
    return ['company', { name, sunbiz_document_number: null }]
  const p = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
  if (!p || /\b(?:JR|SR|III?|IV|LLC|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES)\b/.test(name))
    return
  const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
  return [
    'person',
    {
      last_name: title(p[1]),
      first_name: title(p[2]),
      middle_name: title(p[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function parties(put, link) {
  const cache = new Map()
  return async function add(names, sale) {
    for (const raw of new Set(names.map(clean))) {
      const party = ownerParty(raw)
      if (!party) continue
      const [type, entity] = party
      const key = JSON.stringify(entity)
      if (!cache.has(key)) cache.set(key, await put(type, entity, 'parcel', type + '_' + (cache.size + 1)))
      if (sale) await link('sales_history_has_' + type, sale, cache.get(key))
      else await link(type + '_has_property', cache.get(key), 'property')
    }
  }
}

function structure(fields) {
  return {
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
    ...fields,
  }
}

function utility(fields) {
  return {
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
    ...fields,
  }
}

async function mapPreparedRecord(helpers) {
  const { main, link, put, finish, pin, primary, property } = await record(helpers)
  const { $, text } = main
  await put('parcel', { parcel_identifier: pin })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = amount(text('DEEDED ACRES'))
  if (acres > 0) {
    await put('lot', lot(acres, null))
    await link('property_has_lot', 'property', 'lot')
  }
  const add = parties(put, link)
  await add(
    $('#Names1 .inner-label')
      .toArray()
      .filter((x) => clean($(x).text()) === 'OWNER')
      .map((e) => $(e).next().text()),
  )
  const markets = marketRows($)
  const { row, districts } = annual(main, markets)
  markets.set(main.year, row)
  for (const [year, data] of markets) {
    const tax = await put('tax', data, 'parcel', 'tax_' + year)
    await link('property_has_tax', 'property', tax)
    if (year === main.year)
      for (const [j, [name, type]] of districts.entries()) {
        const district = await put(
          'tax_jurisdiction',
          { jurisdiction_name: name, jurisdiction_type: type },
          'parcel',
          'tax_jurisdiction_' + (j + 1),
        )
        await link('tax_has_tax_jurisdiction', tax, district)
      }
  }
  const deeds = {
    'WARRANTY DEED': 'Warranty Deed',
    'QUITCLAIM DEED': 'Quitclaim Deed',
    'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    'CORRECTION DEED': 'Correction Deed',
    'DEED OF CORRECTION': 'Correction Deed',
    'TRUSTEES DEED': "Trustee's Deed",
    'GIFT DEED': 'Gift Deed',
    'DEED OF GIFT': 'Gift Deed',
  }
  for (const [i, { data, ref, kind, buyer }] of transfers($, property).entries()) {
    const sale = await put('sales_history', data, 'parcel', 'sales_history_' + (i + 1))
    await link('property_has_sales_history', 'property', sale)
    const match = /^(\d+) (\d+)$/.exec(ref)
    if (match) {
      const deed = { book: match[1], page: match[2] }
      if (deeds[kind]) deed.deed_type = deeds[kind]
      const key = await put('deed', deed, 'parcel', 'deed_' + (i + 1))
      await link('sales_history_has_deed', sale, key)
    }
    await add(buyer.split(';'), sale)
  }
  if (primary.length === 1) {
    const b = primary[0],
      d = b.details
    const fields = {}
    const stories = /NUMBER OF STORIES (\d+(?:\.\d+)?)/.exec(d)
    if (stories && Number(stories[1]) > 0) fields.number_of_stories = Number(stories[1])
    if (/FOUNDATION CONT WALL-CONC BLOCK/.test(d)) fields.foundation_material = 'Concrete Block'
    if (/INTERIOR FINISH DRYWALL(?:\/| )/.test(d)) fields.interior_wall_surface_material_primary = 'Drywall'
    if (/EXTERIOR WALL WOOD FRAME /.test(d)) fields.primary_framing_material = 'Wood Frame'
    const attic = /ATTIC, UNFINISHED ([\d,]+) SQUARE FT/.exec(d)
    if (attic) fields.unfinished_upper_story_area = amount(attic[1])
    if (/FOUNDATION CONT WALL-BRICK/.test(d)) fields.foundation_material = 'Brick'
    if (/EXTERIOR WALL LOG /.test(d)) fields.exterior_wall_material_primary = 'Log'
    if (/EXTERIOR WALL BRICK VENEER /.test(d)) fields.exterior_wall_material_primary = 'Brick'
    if (/EXTERIOR WALL VINYL SIDING /.test(d)) fields.exterior_wall_material_primary = 'Vinyl Siding'
    if (/ROOF TYPE HIP ROOF/.test(d)) fields.roof_design_type = 'Hip'
    if (/ROOF COVER METAL, CORRUGATED/.test(d)) {
      fields.roof_material_type = 'Metal'
      fields.roof_covering_material = 'Metal Corrugated'
    }
    if (/ROOF COVER COMPOSITION SHINGLE/.test(d)) fields.roof_material_type = 'Composition'
    if (/ROOF COVER WOOD SHAKES/.test(d)) fields.roof_material_type = 'Wood'
    const base = /BASE COST SFR, 1 STORY ([\d,]+) SQUARE FT/.exec(d)
    if (base && amount(base[1]) === b.area) fields.finished_base_area = b.area
    if (Object.keys(fields).length) {
      await put('structure', structure(fields))
      await link('property_has_structure', 'property', 'structure')
    }
    const systems = {}
    if (/FORCED HOT AIR W\/ AC/.test(d)) systems.heating_system_type = 'Central'
    if (/FURNACE, ELECTRIC/.test(d))
      Object.assign(systems, { heating_system_type: 'ElectricFurnace', heating_fuel_type: 'Electric' })
    if (/HEATING & COOLING HEAT PUMP, ELECTRIC/.test(d))
      Object.assign(systems, { heating_system_type: 'HeatPump', heating_fuel_type: 'Electric' })
    if (/HEATING & COOLING GAS PACK/.test(d))
      Object.assign(systems, {
        heating_system_type: 'Gas',
        hvac_system_configuration: 'PackagedUnit',
        hvac_equipment_component: 'PackageUnit',
      })
    if (Object.keys(systems).length) {
      await put('utility', utility(systems))
      await link('property_has_utility', 'property', 'utility')
    }
  }
  finish()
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["roll#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
