import { load } from 'cheerio'
const url = 'https://assessor.tulsacounty.org/Property/Info'
const tidy = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const cells = ($, tr) =>
  $(tr)
    .children('th,td')
    .toArray()
    .map((el) => tidy($(el).text()))
function field($, label) {
  const row = $('#modernPropertyInfo th')
    .filter((_, el) => tidy($(el).text()) === label)
    .parent()
  if (row.length !== 1 || row.children('td').length !== 1) throw invalidSourceRecord;
  return row.children('td')
}
const bad =
  /\b(?:UNKNOWN|UNK|NA|N A|N\/A|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|UNNAMED|UNADDRESSED|VACANT|NONE|NULL|TBD|PENDING|INVALID|TEST|TBA|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNDETERMINED|UNDEFINED|NO STREET|PO BOX|P O BOX)\b/
function situs(line) {
  if (!line || bad.test(line)) throw Error('Missing situs')
  const zip = / (74\d{3})(?:-?(\d{4}))?$/.exec(line)
  if (!zip) throw Error('Missing situs ZIP')
  const text = line.slice(0, zip.index)
  // The assessor prints a single line. Only split an explicit locality, without
  // guessing the city from the county name, owner mailing address or ZIP.
  const city =
    / (TULSA|BROKEN ARROW|SAND SPRINGS|BIXBY|JENKS|GLENPOOL|OWASSO|SPERRY|SKIATOOK|SAPULPA|CATOOSA|COWETA|COLLINSVILLE|LEONARD|MOUNDS|KIEFER|LOTSEE|LIBERTY)$/.exec(
      text,
    )
  if (!city) throw Error('Missing or ambiguous situs city')
  return {
    ...street(text.slice(0, city.index)),
    city_name: city[1],
    county_name: 'Tulsa',
    state_code: 'OK',
    country_code: 'US',
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}
function street(line) {
  const unit = / (?:# *|(?:UNIT|STE|APT|SUITE) )([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift(),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = {
    AV: 'Ave',
    AVE: 'Ave',
    ST: 'St',
    RD: 'Rd',
    DR: 'Dr',
    PL: 'Pl',
    PKWY: 'Pkwy',
    CT: 'Ct',
    CIR: 'Cir',
    BLVD: 'Blvd',
    HWY: 'Hwy',
    EXPY: 'Expy',
    LN: 'Ln',
    TER: 'Ter',
    TR: 'Trl',
    TRL: 'Trl',
    WAY: 'Way',
    SQ: 'Sq',
    PLZ: 'Plz',
  }[parts.pop()]
  const name = parts.join(' ')
  if (
    bad.test(line) ||
    !suffix ||
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !(/^[1-9]\d*(?:ST|ND|RD|TH)?$/.test(name) || /^[A-Z][A-Z '-]*$/.test(name)) ||
    parts.some((x) => dir.test(x)) ||
    /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|BOX|AND|OR)\b/.test(name) ||
    /^0+$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function verify($, account) {
  const header = $('#modernPropertyInfo h5').filter((_, el) => /^R\d/.test(tidy($(el).text())))
  const cell = field($, 'Situs Address'),
    line = tidy(cell.text())
  const id = tidy(field($, 'Parcel ID').text())
  if (
    header.length !== 1 ||
    tidy(header.text()) !== account ||
    !/^\d{5}-\d{2}-\d{2}-\d{5}$/.test(id) ||
    'R' + id.replace(/-/g, '') !== account ||
    cell.find('br').length ||
    tidy(header.next('h6').text()) !== line ||
    tidy($('title').text()) !== 'Tulsa County Assessor - ' + line
  )
    throw invalidSourceRecord;
  return { pin: id.replace(/-/g, ''), address: situs(line.toUpperCase()) }
}
function amount(v) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Invalid amount ' + v)
  return Number(v.replace(/[$,]/g, ''))
}
function buildings($) {
  const tables = $('table').filter((_, t) => tidy($(t).find('th').first().text()) === 'Tax Year')
  const years = new Map()
  for (const el of tables.toArray()) {
    const [upper, lower, ...rows] = $(el)
      .find('tr')
      .toArray()
      .map((tr) => cells($, tr))
    if (
      upper.join('|') !== 'Tax Year|Yr Blt|Property Type|Livable|Stories|Story Height|Baths|Roof' ||
      lower.join('|') !== 'Imp #|Use|Foundation|Exterior|HVAC Type' ||
      rows.length % 2
    )
      throw invalidSourceRecord;
    for (let i = 0; i < rows.length; i += 2) {
      const [yr, built, type, area, stories, height, baths, roof] = rows[i]
      const [n, use, foundation, exterior, hvac] = rows[i + 1]
      if (
        rows[i].length !== 8 ||
        rows[i + 1].length !== 5 ||
        !/^20\d\d$/.test(yr) ||
        !/^[1-9]\d*(?:\.0+)?$/.test(n)
      )
        throw invalidSourceRecord;
      if (!years.has(+yr)) years.set(+yr, [])
      const list = years.get(+yr)
      if (list.some((b) => b.number === +n)) throw Error('Duplicate improvement')
      const size = /^([\d,]+) sqft$/.exec(area)
      list.push({
        number: +n,
        built: /^\d{4}$/.test(built) && +built > 1600 && +built <= +yr + 1 ? +built : null,
        type,
        area: size ? amount(size[1]) : null,
        stories: stories ? amount(stories) : null,
        height,
        baths,
        roof,
        use,
        foundation,
        exterior,
        hvac,
      })
    }
  }
  const current = Math.max(
    ...$('#tax-table thead th')
      .toArray()
      .map((x) => +tidy($(x).text())),
  )
  if (!Number.isInteger(current) || current < 1900 || Math.max(...years.keys()) > current)
    throw invalidSourceRecord;
  if ($('#AccountBadge_Vacant').length && years.has(current)) throw invalidSourceRecord;
  return years.get(current) || []
}
function valuations($) {
  const table = $('#tax-table'),
    ex = $('table.table-exemption')
  const header = (t) =>
    t
      .find('thead th')
      .toArray()
      .slice(1)
      .map((x) => tidy($(x).text()))
  const years = header(table)
  if (
    table.length !== 1 ||
    !years.length ||
    new Set(years).size !== years.length ||
    years.some((y) => !/^20\d\d$/.test(y)) ||
    ex.length > 1 ||
    (ex.length && header(ex).join() !== years.join())
  )
    throw invalidSourceRecord;
  const rows = new Map()
  for (const el of table.find('tbody tr').toArray()) {
    const [label, ...values] = cells($, el)
    if (rows.has(label)) throw invalidSourceRecord;
    rows.set(label, values)
  }
  return years.map((year, i) => {
    function value(name) {
      const row = rows.get(name)
      if (row?.length !== years.length) throw invalidSourceRecord;
      return amount(name === 'Exemptions' ? row[i].replace(/^-/, '') : row[i])
    }
    const market = value('Fair Cash(Market) Value'),
      land = value('Land Value'),
      building = value('Improvement Value')
    const gross = value('Gross Assessed Value'),
      exemption = value('Exemptions'),
      net = value('Net Assessed Value')
    if (gross - exemption !== net || Math.abs(land + building - market) > 1)
      throw Error('Conflicting tax components')
    if (
      +year === Math.max(...years.map(Number)) &&
      (amount(tidy($('#MarketValueHeader').parent().text())) !== market ||
        amount(tidy($('#NetAssessedValHeader').parent().text())) !== net)
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: +year,
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: market,
      property_assessed_value_amount: gross,
      property_exemption_amount: exemption,
      property_taxable_value_amount: net,
      millage_rate: value('Tax Rate'),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // The displayed bill is only an estimate. The capped amount precedes the assessment ratio.
    const claims = []
    for (const tr of ex.find('tbody tr').toArray()) {
      const cols = $(tr).children('td')
      if (cols.length !== years.length) throw invalidSourceRecord;
      if (cols.eq(i).find('.fa-check').length) claims.push(tidy($(tr).children('th').text()))
    }
    return { tax, claims }
  })
}
function transfers($) {
  const table = $('#SaleDate').closest('table')
  if (!table.length && !$('#SaleDate2').length) return []
  const head = cells($, table.find('thead tr'))
  const mobile = $('#SaleDate2')
    .first()
    .closest('table')
    .find('tbody tr')
    .toArray()
    .map((tr) => cells($, tr))
    .filter((v) => v.length === 2)
  if (
    table.length !== 1 ||
    head.join('|') !== 'Sale Date|Grantor|Grantee|Sale Price|Deed Type|Document Number'
  )
    throw invalidSourceRecord;
  const rows = table.find('tbody tr').toArray()
  if (mobile.length !== rows.length * 6) throw invalidSourceRecord;
  // The tooltip template occurs on every account. Only an actual badge or row annotation flags a combined sale.
  const multi =
    $('#AccountBadge_MultiParcel').length > 0 ||
    /multi[ -]?parcel/i.test(table.html()) ||
    $('[id^=AccountBadge_]')
      .toArray()
      .some((x) => /multi.*parcel/i.test($(x).attr('id')))
  const seen = new Set()
  return rows
    .map((el, i) => {
      const row = cells($, el)
      if (
        row.length !== 6 ||
        row.some((v, j) => mobile[i * 6 + j][0] !== head[j] || mobile[i * 6 + j][1] !== v)
      )
        throw invalidSourceRecord;
      const [raw, grantor, grantee, price, kind, doc] = row
      const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(raw)
      if (!m) throw Error('Missing sale date')
      const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
      if (
        new Date(date).toISOString().slice(0, 10) !== date ||
        /^(1899-12-30|1900-01-01|1911-11-11)$/.test(date)
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      if (!multi && price && amount(price) > 0) sale.purchase_price_amount = amount(price)
      const deed = {}
      const parts = /^(?:(\d+)(?: |$))?(?:BK-(\d+)\s*PG-(\d+))?$/.exec(doc)
      if (!parts) throw Error('Unexpected document identifier ' + doc)
      if (parts[1] && !/^0+$/.test(parts[1])) {
        if (seen.has(parts[1])) throw Error('Repeated instrument')
        seen.add(parts[1])
        deed.instrument_number = parts[1]
      }
      if (parts[2]) {
        deed.book = parts[2]
        deed.page = parts[3]
      }
      const type =
        {
          'General Warranty Deed': 'Warranty Deed',
          'Quit Claim Deed': 'Quitclaim Deed',
          'Corrected Quit Claim Deed': 'Correction Deed',
          'Contract For Deed': 'Contract for Deed',
          "Personal Representative's Deed": 'Personal Representative Deed',
          'Release Contract for Deed Transfer': 'Release of Contract',
        }[kind] ||
        ([
          'Warranty Deed',
          'Special Warranty Deed',
          "Trustee's Deed",
          "Sheriff's Deed",
          'Tax Deed',
          'Quitclaim Deed',
          'Correction Deed',
          'Gift Deed',
          'Transfer on Death Deed',
          'Joint Tenancy Deed',
        ].includes(kind)
          ? kind
          : null)
      if (type) deed.deed_type = type
      return { sale, deed, grantor, grantee }
    })
    .sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const account = q?.accountNo?.[0]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'property' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !/^R\d{14}$/.test(account) ||
    !Array.isArray(q.accountNo) ||
    q.accountNo.length !== 1 ||
    Object.keys(q).length !== 1 ||
    !input.capture_documents.property
  )
    throw invalidSourceRecord;
  const $ = load(await readCapture('property'))
  const { pin, address } = verify($, account)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, key, obj) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.property,
  )
  const raw = tidy(field($, 'Legal Description').text())
  const m =
    /^Subdivision: (.+?) \((\d{5})\)\s*Legal: (.*?)\s*Section: (\d+) Township: (\d+) Range: (\d+)$/.exec(
      raw,
    )
  if (!m || !pin.startsWith(m[2]) || pin.slice(7, 9) !== m[4])
    throw invalidSourceRecord;
  const lotBlock = /^(?:LT|LOT) (\d+[A-Z]?)(?: (?:BLK|BLOCK) (\d+[A-Z]?))?$/.exec(m[3])
  const location = {
    section: m[4],
    township: m[5],
    range: m[6],
    lot: lotBlock?.[1] || null,
    block: lotBlock?.[2] || null,
  }
  const property = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: m[3] || null,
  }
  if (m[1] !== 'UNPLATTED') property.subdivision = m[1]
  const b = buildings($)
  const usage = tidy(field($, 'Account Type').text())
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(usage))
    property.property_usage_type = usage
  if (b.length) property.build_status = 'Improved'
  else if ($('#AccountBadge_Vacant').length) property.build_status = 'VacantLand'
  if (b.length === 1 && b[0].built) property.property_structure_built_year = b[0].built
  await emit('property', 'property', property)
  for (const [key, obj] of [
    ['location', location],
    ['normalized_address', address],
    ['file', { name: 'Tulsa County Assessor ' + account, original_url: url + '?accountNo=' + account }],
  ]) {
    await emit(key, key, obj)
    await link('property_has_' + (key === 'normalized_address' ? 'address' : key), 'property', key)
  }
  await link(
    'property_has_parcel',
    'property',
    await emit('parcel', 'parcel', { parcel_identifier: pin }),
  )
  const area = tidy(field($, 'Land Area').text())
  const sizes = /^([\d,.]+) acres? \/ ([\d,]+) sq ft$/i.exec(area)
  if (sizes && amount(sizes[2]) > 0) {
    const lot = {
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
    lot.lot_area_sqft = amount(sizes[2])
    if (amount(sizes[1]) > 0) lot.lot_size_acre = amount(sizes[1])
    lot.lot_type =
      lot.lot_area_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await link('property_has_lot', 'property', await emit('lot', 'lot', lot))
  }
  const parties = new Map()
  async function party(name) {
    if (
      !name ||
      /\b(?:TRUST|TRUSTEE|TRUSTEES|TTEES|ET AL|ETAL|ESTATE|CUSTODIAN|FBO|REVOCABLE|UNKNOWN|NONE)\b|;|\//.test(
        name,
      )
    )
      return
    if (parties.has(name)) return parties.get(name)
    let type, facts
    if (
      /\b(?:LLC|INC|CORP|CORPORATION|LTD|COMPANY|LLP)\.?$/.test(name) &&
      !/\b(?:LLC|INC|CORP|LTD)\b.+\b(?:LLC|INC|CORP|LTD)\b/.test(name)
    ) {
      type = 'company'
      facts = { name, sunbiz_document_number: null }
    } else {
      // Do not split joint names, infer a shared surname or guess the order of legacy records.
      const single = /^([A-Z][A-Z'-]+), ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*))?$/.exec(name)
      if (
        !single ||
        /\b(?:AND|OR|JR|SR|II|III|IV|BANK|ASSOCIATES|CO|AGENCY|CITY|COUNTY|STATE)\b/.test(name)
      )
        return
      const title = (v) => v.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase())
      type = 'person'
      facts = {
        birth_date: null,
        first_name: null,
        last_name: null,
        middle_name: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
      Object.assign(facts, {
        last_name: title(single[1]),
        first_name: title(single[2]),
        middle_name: single[3] ? title(single[3]) : null,
      })
    }
    const key = await emit(type, type + '_' + parties.size, facts)
    parties.set(name, { key, type })
    return parties.get(name)
  }
  const owner = await party(tidy(field($, 'Owner Name').text()))
  if (owner) {
    await link(owner.type + '_has_property', owner.key, 'property')
    const mail = field($, 'Owner Mailing Address')
      .html()
      .split(/<br\s*\/?>/i)
      .map((x) => tidy(x).toUpperCase())
    const place = /^([A-Z][A-Z '-]*?)\s*,\s*([A-Z]{2}) (\d{5})(?:-?(\d{4}))?$/.exec(mail[1])
    if (mail.length === 2 && place && !bad.test(place[1])) {
      let addr
      try {
        const number = /^([1-9]\d*)-([A-Z]) /.exec(mail[0])
        addr = street(number ? mail[0].replace(number[0], number[1] + ' ') : mail[0])
        if (number) addr.street_number = number[1] + '-' + number[2]
      } catch {
        /* PO boxes or ambiguous mailing streets stay in source. */
      }
      if (addr) {
        const value = {
          ...addr,
          city_name: place[1],
          state_code: place[2],
          country_code: 'US',
          postal_code: place[3],
          plus_four_postal_code: place[4] || null,
        }
        await link(
          owner.type + '_has_mailing_address',
          owner.key,
          await emit('normalized_address', 'normalized_address_mail', value),
        )
      }
    }
  }
  const roomCounts = new Map()
  async function layout(type, details) {
    const index = (roomCounts.get(type) || 0) + 1
    roomCounts.set(type, index)
    const facts = {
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
    Object.assign(
      facts,
      { space_type: type, space_type_index: String(index), is_finished: true, is_exterior: false },
      details,
    )
    const key = await emit(
      'layout',
      'layout_' + type.toLowerCase().replace(/[^A-Za-z]+/g, '_') + '_' + index,
      facts,
    )
    await link('property_has_layout', 'property', key)
    return key
  }
  for (const item of b) {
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
    if (item.stories > 0) structure.number_of_stories = item.stories
    if (/^Ranch\b/.test(item.use)) structure.architectural_style_type = 'Ranch'
    if (item.roof === 'Composition Shingle') structure.roof_material_type = 'Composition'
    if (item.roof === 'Metal') structure.roof_material_type = 'Metal'
    if (item.foundation === 'Crawl Space') structure.foundation_type = 'Crawl Space'
    if (item.foundation === 'Slab') structure.foundation_type = 'Slab on Grade'
    if (item.exterior === 'Frame Vinyl') structure.exterior_wall_material_primary = 'Vinyl Siding'
    const key = await emit('structure', 'structure_' + item.number, structure)
    if (b.length === 1) await link('property_has_structure', 'property', key)
    // Only positive livable area supports a finished interior building layout.
    let building
    if (item.area) {
      building = await layout('Building', {
        building_number: item.number,
        built_year: item.built,
        livable_area_sq_ft: item.area,
        heated_area_sq_ft: item.area,
        area_under_air_sq_ft: item.area,
      })
      await link('layout_has_structure', building, key)
    }
    if (item.hvac === 'Cool Air in Heat Ducts') {
      const utility = {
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
      utility.cooling_system_type = 'CentralAir'
      const uk = await emit('utility', 'utility_' + item.number, utility)
      if (building) await link('layout_has_utility', building, uk)
      if (b.length === 1) await link('property_has_utility', 'property', uk)
    }
    // The assessor's Baths legend assigns one tenth to each half bath.
    const count = /^(\d{1,2})\.(\d)0$/.exec(item.baths)
    if (building && count) {
      for (const [kind, total] of [
        ['Full Bathroom', +count[1]],
        ['Half Bathroom / Powder Room', +count[2]],
      ]) {
        for (let n = 0; n < total; n++)
          await link('layout_has_layout', building, await layout(kind, { building_number: item.number }))
      }
    }
  }
  const assessments = valuations($)
  for (const { tax } of assessments.sort((a, b) => b.tax.tax_year - a.tax.tax_year)) {
    const key = await emit('tax', 'tax_' + tax.tax_year, tax)
    await link('property_has_tax', 'property', key)
  }
  const sales = transfers($)
  for (const [i, { sale, deed, grantor, grantee }] of sales.entries()) {
    const key = await emit('sales_history', 'sales_history_' + i, sale)
    await link('property_has_sales_history', 'property', key)
    if (Object.keys(deed).length)
      await link('sales_history_has_deed', key, await emit('deed', 'deed_' + i, deed))
    for (const name of new Set([grantor, grantee])) {
      const actor = await party(name)
      if (actor) await link('sales_history_has_' + actor.type, key, actor.key)
    }
  }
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
