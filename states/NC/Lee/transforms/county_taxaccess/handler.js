// Lee County Tax Administration, NC. One parcel, current roll and its own linked cards.
const modes = ['profileall', 'full_legal', 'land_main', 'dweldat_main', 'value_history', 'sales']
const url = 'https://taxaccess.leecountync.gov/pt/datalets/datalet.aspx'
const valid = (id) => typeof id === 'string' && /^(?!0+$|9+$)\d{12}$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const result = Object.create(null)
  table.find('tr').each((_, row) => {
    const cells = $(row).children('td')
    if (cells.length !== 2 || !cells.eq(1).hasClass('DataletData')) return
    const label = clean(cells.eq(0).text()).replace(/:$/, '')
    const value = clean(cells.eq(1).text())
    if (!label) {
      if (value && Object.hasOwn(result, 'Notes')) result.Notes += ' ' + value
      return
    }
    if (Object.hasOwn(result, label)) throw Error('Repeated ' + name + ' field ' + label)
    result[label] = value
  })
  return result
}
const invalid =
  /\b(?:NO ADDRESS|NO NAME|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|TBD|VACANT|MISSING|TEST|VARIOUS|UNDEFINED|NONE|NULL|N A|NA|UNK|MULTIPLE|ADDRESS|NOT ASSIGNED|P O BOX|PO BOX|AND|OR|UNAVAILABLE|REDACTED|X+)\b/i
function address(line, unit) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z][A-Z '.-]+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /^99999/.test(match[1]) ||
    invalid.test(line) ||
    invalid.test(unit) ||
    (unit && match[3] && unit !== match[3])
  )
    throw invalidSourceRecord;
  unit = unit || match[3] || ''
  if (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const dir = (x) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Way Pl Dr Cir Ln Ct Ave Pkwy Rd Blvd Trl Hwy Ter Trce Run Bnd Path Loop Walk Pt Cv Sq Xing Rdg Ext Gln Plz Pass Lndg'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = dir(parts[0]) ? parts.shift() : null
  if (
    !parts.length ||
    parts.some(
      (x) =>
        dir(x) ||
        /^(?:APT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|BOX|DR|LN|RD|CT|AVE|STREET|ROAD|DRIVE|LANE|COURT|CIRCLE)$/.test(
          x,
        ),
    ) ||
    (!suffix && parts.length < 2)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Lee',
    state_code: 'NC',
    street_number: match[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function verify($, id, mode, n, roll) {
  const year = $('#hdTaxYear').attr('value')
  const header = clean($('td.DataletHeaderBottom[align=right]').text())
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !clean($('title').text()).includes('Lee County Tax Administration') ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + id ||
    !header ||
    /withheld|protected by request|test parcel/i.test($('.holder').text())
  )
    throw invalidSourceRecord;
  for (const [k, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '000',
    hdMode: mode.toUpperCase(),
    hdCard: String(n),
    hdTaxYear: year,
  })) {
    const f = $('input[id="' + k + '"]')
    if (f.length !== 1 || f.attr('value') !== v) throw Error('Conflicting ' + k)
  }
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    if (p['ParID / PIN'] !== id + ' /' || p['Tax Year'] !== year) throw invalidSourceRecord;
    roll.year = year
    roll.header = header
    roll.street = fields($, 'Legal')['Physical Address']
    if (
      !/^[1-9]\d* /.test(roll.street) ||
      invalid.test(roll.street) ||
      !(header === roll.street || header.startsWith(roll.street + ' '))
    )
      throw invalidSourceRecord;
  }
  if (year !== roll.year || header !== roll.header) throw invalidSourceRecord;
  if (mode === 'full_legal') {
    const d = fields($, 'Legal Description')
    const street = d['Property Address']
    // Full Legal joins a house-number suffix that Summary prints separately.
    if (
      !street ||
      !(street === roll.street || street === roll.street.replace(/^(\d+) ([A-Z]) /, '$1$2 ')) ||
      d['Condo Bldg #'] ||
      (d['Unit #'] && d['Condo Unit #'] && d['Unit #'] !== d['Condo Unit #'])
    )
      throw invalidSourceRecord;
    const unit = d['Unit #'] || d['Condo Unit #']
    if (clean([roll.street, d['Unit Desc'], d['Unit #']].filter(Boolean).join(' ')) !== header)
      throw invalidSourceRecord;
    roll.address = address(street, unit)
  }
}
// Follow the displayed same-parcel navigation only.
function next($, id, mode, n, year) {
  const arrows = $('a.NavArrows[title="next page"]')
  const pages = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (!arrows.length && !pages.length && n === 1) return null
  if (
    pages.length !== 1 ||
    +pages[0][1] !== n ||
    +pages[0][2] < n ||
    arrows.length !== Number(+pages[0][2] > n)
  )
    throw Error('Broken card sequence')
  if (!arrows.length) return null
  const a =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      arrows.attr('href'),
    )
  if (!a || a[1] !== mode || a[2] !== id || a[3] !== year || +a[4] !== n + 1 || a[5] !== a[7])
    throw invalidSourceRecord;
  return { jur: ['000'], taxyr: [year], card: [a[4]], item: [a[5]], State: [a[6]], items: [a[7]] }
}
async function pages(id, read) {
  const roll = {},
    records = {}
  for (const mode of modes) {
    records[mode] = []
    let extra = {}
    for (let n = 1; extra; n++) {
      const key = mode.replaceAll('_', '') + (n === 1 ? '' : n)
      const $ = await read(key, { mode: [mode], UseSearch: ['no'], pin: [id], ...extra })
      verify($, id, mode, n, roll)
      extra = next($, id, mode, n, roll.year)
      records[mode].push({ key, $ })
    }
  }
  return { roll, records }
}

import * as cheerio from 'cheerio'
function grid($, name, columns) {
  const t = $('table[id="' + name + '"]')
  if (t.length !== 1) throw Error('Expected one ' + name + ' table')
  const rows = []
  t.find('tr').each((_, r) => {
    const cells = $(r)
      .children('td')
      .toArray()
      .map((c) => clean($(c).text()))
    if (cells.some(Boolean)) rows.push(cells)
  })
  if (
    rows.shift()?.join('|') !== columns ||
    !rows.length ||
    rows.some((r) => r.length !== columns.split('|').length)
  )
    throw invalidSourceRecord;
  return rows
}
function amount(s) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)) throw Error('Invalid amount ' + s)
  const n = Number(s.replaceAll(',', ''))
  if (!Number.isSafeInteger(n)) throw Error('Amount out of range')
  return n
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  let seq = 0,
    count = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function entity(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }
  const captures = input.captures.captures
  const id = captures.find((c) => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { records, roll } = await pages(id, async (key, query) => {
    const req = captures.find((c) => c.name === key)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.keys(query).some((k) => JSON.stringify(q[k]) !== JSON.stringify(query[k]))
    )
      throw Error('Missing or conflicting capture ' + key)
    count++
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    if (input.capture_documents?.[key])
      await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const original_url =
      url +
      '?' +
      Object.entries(q)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&')
    await entity('file', 'file_' + key, { name: 'Lee County NC ' + id + ' ' + key, original_url }, key)
    return cheerio.load(await readCapture(key))
  })
  if (count !== captures.length) throw invalidSourceRecord;
  const { year } = roll,
    profile = records.profileall[0].$,
    legal = fields(records.full_legal[0].$, 'Legal Description')
  const description = fields(profile, 'Description'),
    owners = fields(profile, 'Owner')
  const vacant = ['VACANT', 'VACANT LND'].includes(legal['Unit Desc'])
  if (legal['Legal Desc 1'] !== fields(profile, 'Legal')['Legal Description 1'])
    throw Error('Conflicting legal descriptions')
  const property = {
    parcel_identifier: id,
    property_type: vacant
      ? 'VacantLand'
      : description['Land Use'] === '110 : SINGLE FAMILY RESIDENCE(S)'
        ? 'SingleFamily'
        : 'LandParcel',
    property_legal_description_text:
      [1, 2, 3]
        .map((n) => legal['Legal Desc ' + n])
        .filter(Boolean)
        .join(' ') || null,
    subdivision: legal['Subdivision Name'] || null,
    zoning: description.Zoning || null,
  }
  if (vacant) property.build_status = 'VacantLand'
  if (legal['Unit Desc'] === 'DWELLING') property.build_status = 'Improved'
  const usage = description.Class?.split(' : ')[1]
  if (['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL', 'AGRICULTURAL'].includes(usage))
    property.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
  if (/^[1-9]\d*$/.test(description['Living Units']))
    property.number_of_units = +description['Living Units']
  const propertySources = ['profileall', 'fulllegal']
  if (
    records.dweldat_main?.length === 1 &&
    records.dweldat_main[0].$('table[id="Characteristics"]').length
  ) {
    if (vacant) throw Error('Conflicting occupancy and dwelling')
    const built = fields(records.dweldat_main[0].$, 'Characteristics')['Year Built']
    if (/^\d{4}$/.test(built) && +built >= 1700 && built <= year) {
      property.property_structure_built_year = +built
      propertySources.push('dweldatmain')
    }
  }
  await entity('property', 'property', property, ...propertySources)
  await entity('normalized_address', 'normalized_address', roll.address, 'profileall', 'fulllegal')
  await link('property_has_address', 'property', 'normalized_address')
  if (legal['Subd Block'] || legal['Subd Lot']) {
    await entity(
      'location',
      'location',
      {
        block: legal['Subd Block'] || null,
        lot: legal['Subd Lot'] || null,
        range: null,
        section: null,
        township: null,
      },
      'fulllegal',
    )
    await link('property_has_location', 'property', 'location')
  }
  for (const c of captures) await link('property_has_file', 'property', 'file_' + c.name)
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'profileall')
  await link('property_has_parcel', 'property', 'parcel')
  const landRows = grid(
    records.land_main[0].$,
    'Land',
    'Line #:|Land Type:|Land Code:|In Use:|Acres:|Sq Ft:|Influence Factor:|Influence %:|Vacant Factor:|Influence %:|Land Value|Notes:',
  )
  const total = landRows.at(-1)
  if (
    total[0] !== 'Total:' ||
    amount(total[10]) !== amount(fields(profile, 'Valuation')['Appraised Land'])
  )
    throw invalidSourceRecord;
  const acres = Number(total[4])
  if (
    !Number.isFinite(acres) ||
    acres < 0 ||
    (description['Calculated Acres'] && acres !== Number(description['Calculated Acres']))
  )
    throw Error('Conflicting acreage')
  if (acres || total[5]) {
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
    lot.lot_area_sqft = total[5] ? amount(total[5]) : null
    if (acres) {
      lot.lot_size_acre = acres
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    await entity('lot', 'lot', lot, 'landmain')
    await link('property_has_lot', 'property', 'lot')
  }
  const people = new Map()
  async function party(name, source, sale) {
    if (!name || /\b(?:HEIRS|ESTATE|TRUST|TRUSTEE|ET AL|C\/O|AND|DECEASED|UNKNOWN)\b|[;&/]/.test(name))
      return
    let kind, facts
    const m = /^([A-Z][A-Z '-]+), ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*?))?(?: (JR|SR|II|III|IV))?$/.exec(
      name,
    )
    if (/ (LLC|CORPORATION|CORP|INC|LTD|LLP|LP|COMPANY)\.?$/.test(name)) {
      kind = 'company'
      facts = { name, sunbiz_document_number: null }
    } else if (m) {
      const title = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) : null)
      const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
      kind = 'person'
      facts = {
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: m[3] === suffix ? null : title(m[3]),
        prefix_name: null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    } else return
    let key = people.get(name)
    if (!key) {
      key = kind + '_' + people.size
      people.set(name, key)
      await entity(kind, key, facts, source)
    } else await link(kind + '_has_source_http_request', key, 'source_http_request_' + source)
    if (sale) await link('sales_history_has_' + kind, sale, key)
    else await link(kind + '_has_property', key, 'property')
  }
  for (const name of new Set([owners.Name, owners['Name 2']])) await party(name, 'profileall')
  const dwellings = records.dweldat_main
  for (const [i, { key, $ }] of dwellings.entries()) {
    if (clean($('.holder').text()) === '-- No Data --') {
      if (legal['Unit Desc'] === 'DWELLING') throw invalidSourceRecord;
      continue
    }
    const d = fields($, 'Characteristics'),
      rows = grid($, 'Dwellings', 'Card #:|Style:|Year Built:|Stories:|SFLA:|RCN|RCNLD:')
    const [card, style, built, stories, area] = rows[i]
    if (
      vacant ||
      rows.length !== dwellings.length ||
      d['Card #'] !== card ||
      d.Style !== style ||
      built !== d['Year Built'] ||
      amount(area) !== amount(d['Sq Ft Liv Area'])
    )
      throw invalidSourceRecord;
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
    if (/^\d+(?:\.\d+)?$/.test(stories)) structure.number_of_stories = +stories
    structure.architectural_style_type =
      { 'R : RANCH': 'Ranch', 'C : COLONIAL': 'Colonial' }[style] || null
    if (d['Lower Level'] === '2 : CRAWL') structure.foundation_type = 'Crawl Space'
    if (d['Lower Level'] === '3 : PART') structure.foundation_type = 'Partial Basement'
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
    if (d.Heat === '4 : CENTRAL A/C') utility.cooling_system_type = 'CentralAir'
    if (d['Heating Fuel Type'] === '3 : ELECTRIC') utility.heating_fuel_type = 'Electric'
    if (d['Total Fixtures']) utility.plumbing_fixture_count = amount(d['Total Fixtures'])
    const building = 'layout_building_' + card
    async function layout(type, index, extra = {}) {
      const data = {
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
        data,
        {
          is_finished: true,
          is_exterior: false,
          space_type: type,
          space_type_index: String(index),
          building_number: +card,
        },
        extra,
      )
      const ref =
        type === 'Building'
          ? building
          : 'layout_' + card + '_' + type.replace(/[^A-Za-z]/g, '').toLowerCase() + '_' + index
      await entity('layout', ref, data, key)
      await link('property_has_layout', 'property', ref)
      if (type !== 'Building') await link('layout_has_layout', building, ref)
    }
    // Only create finished building and room layouts for completed dwellings.
    const complete = fields($, 'Pricing Ladder')['Dwelling % Comp'] === '100' && amount(area) > 0
    if (complete) {
      await layout('Building', card, {
        livable_area_sq_ft: amount(area),
        ...(/^\d{4}$/.test(built) && +built >= 1700 && built <= year ? { built_year: +built } : {}),
      })
      for (const [label, type] of [
        ['Bedrooms', 'Bedroom'],
        ['Full Bathrooms', 'Full Bathroom'],
        ['Half Baths', 'Half Bathroom / Powder Room'],
      ]) {
        const n = d[label] ? amount(d[label]) : 0
        if (n > 100) throw Error('Unexpected room count')
        for (let j = 1; j <= n; j++) await layout(type, j, { is_exterior: false })
      }
    }
    for (const [type, obj] of Object.entries({ structure, utility })) {
      if (!Object.values(obj).some((x) => x != null)) continue
      const ref = type + '_' + card
      await entity(type, ref, obj, key)
      if (complete) await link('layout_has_' + type, building, ref)
      if (dwellings.length === 1) await link('property_has_' + type, 'property', ref)
    }
  }
  const values = grid(
    records.value_history[0].$,
    'Real Estate Value History',
    'Tax Year|Cost/Ovr|Appr Land|Appr Bldg|Appraised Total|Deferred Land|Historic|Exempt|SR Exclusion|Vet Exclusion|Taxable Total',
  )
  const seenYears = new Set(),
    current = fields(profile, 'Valuation')
  for (const row of values) {
    const [yr, , land, building, total, deferred, historic, exempt, senior, veteran, taxable] = row
    if (!/^(19|20)\d\d$/.test(yr) || yr > year || seenYears.has(yr))
      throw invalidSourceRecord;
    seenYears.add(yr)
    const key = 'tax_' + yr,
      tax = {
        tax_year: +yr,
        property_land_amount: amount(land),
        property_building_amount: building ? amount(building) : null,
        property_market_value_amount: amount(total),
        property_taxable_value_amount: amount(taxable),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
    if (
      tax.property_land_amount + (tax.property_building_amount ?? 0) !== amount(total) ||
      amount(taxable) > amount(total)
    )
      throw invalidSourceRecord;
    if (exempt) tax.property_exemption_amount = amount(exempt)
    const sources = ['valuehistory']
    if (yr === year) {
      for (const [field, v] of [
        ['Appraised Land', land],
        ['Appraised Building', building],
        ['Appraised Total', total],
        ['Total Assessed', taxable],
        ['Deferred', deferred],
      ]) {
        if (amount(current[field]) !== amount(v)) throw invalidSourceRecord;
      }
      tax.property_assessed_value_amount = amount(current['Total Assessed'])
      sources.push('profileall')
      if (current['Exempts/Excluded'] === '0') tax.property_exemption_amount = 0
      // The pricing ladder includes additions. Do not substitute the base cost or the adjusted roll value.
      const dwelling = records.dweldat_main
      if (dwelling.length === 1 && dwelling[0].$('table[id="Pricing Ladder"]').length) {
        const ladder = fields(dwelling[0].$, 'Pricing Ladder')
        if (ladder['Total RCN W/ Additions'])
          tax.building_replacement_cost_amount = amount(ladder['Total RCN W/ Additions'])
        if (ladder['Total RCNLD']) tax.building_depreciated_value_amount = amount(ladder['Total RCNLD'])
        sources.push('dweldatmain')
      }
    } else if (
      amount(taxable) === amount(total) &&
      ![deferred, historic, exempt, senior, veteran].some((x) => x && amount(x))
    )
      tax.property_assessed_value_amount = amount(total)
    await entity('tax', key, tax, ...sources)
    await link('property_has_tax', 'property', key)
  }
  if (!seenYears.has(year)) throw invalidSourceRecord;
  const district = fields(profile, 'Parcel')['Tax Jurisdiction']?.split(' : ')[1]
  const category = district?.endsWith(' FIRE DISTRICT')
    ? 'Fire District'
    : /^(CITY|TOWN) OF /.test(district)
      ? 'Municipal'
      : null
  if (category) {
    await entity(
      'tax_jurisdiction',
      'tax_jurisdiction',
      { jurisdiction_name: district, jurisdiction_type: category },
      'profileall',
    )
    await link('tax_has_tax_jurisdiction', 'tax_' + year, 'tax_jurisdiction')
  }
  // Compare each detail card to both transaction tables. The separately printed
  // Transfer Date can be a later administrative change. Use Recorded Transaction Date.
  function saleDate(raw) {
    const m = /^(\d\d)-([A-Z]{3})-(\d\d)$/.exec(raw)
    if (!m || ['30-DEC-99', '01-JAN-00', '01-JAN-70'].includes(raw)) throw Error('Invalid sale date')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2]) + 1
    let y = 2000 + Number(m[3])
    if (y > +year) y -= 100
    const iso = y + '-' + String(month).padStart(2, '0') + '-' + m[1]
    if (!month || new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    return iso
  }
  const summary = grid(
    profile,
    'Recorded Transaction',
    'Date|Book|Page|Instrument|Sale Price|Validity Code',
  )
  const salesTable = ($) => grid($, 'Sales', 'Sale Date|Book|Page|Sale Price|Grantor|Grantee')
  const all = salesTable(records.sales[0].$)
  if (summary.length !== all.length || records.sales.length !== all.length)
    throw invalidSourceRecord;
  const seenSales = new Map()
  let prev
  for (const [i, { key, $ }] of records.sales.entries()) {
    const row = all[i],
      [date, book, page, price, grantor, grantee] = row
    const d = fields($, 'Sale Details'),
      qual = d['Qualify or Disqualify Code']?.split(':')[0].trim(),
      instrument = d['Instrument Type']?.replace(/\s*:\s*/, ' - ').trim()
    const detail = ['Sales Date', 'Book', 'Page', 'Sales Price', 'Grantor', 'Grantee'].map((k) => d[k])
    if (
      JSON.stringify(salesTable($)) !== JSON.stringify(all) ||
      JSON.stringify(detail) !== JSON.stringify(row) ||
      JSON.stringify(summary[i]) !== JSON.stringify([date, book, page, instrument, price, qual])
    )
      throw invalidSourceRecord;
    const iso = saleDate(date),
      identity = [iso, book, page].join('/')
    if (prev && iso > prev) throw Error('Unordered transaction')
    prev = iso
    const sale = { ownership_transfer_date: iso }
    const old = seenSales.get(identity)
    if (old && (!book || !page)) throw Error('Missing identity on repeated transfer')
    const ref = old?.ref || 'sales_history_' + i
    const multi =
      /\b(?:PARCELS|TRACTS|LOTS|MULTI|MULTIPLE|TOGETHER|BUNDLE|COMBINED|PACKAGE|ADDITIONAL|ALSO)\b|(?:AND|&|\+)\s*(?:L(?:OT)?|TRACT|PARCEL|PIN|\d)|\b(?:L|LOT|TRACT)\s*\d+\s*(?:[,/]+|[-–]|THRU|TO)\s*\d/i
    if (
      price &&
      amount(price) > 0 &&
      ['0', '2', '3', '4', 'D'].includes(qual) &&
      /^([12]) : LAND (ONLY|AND BUILDING)$/.test(d['Sales Type']) &&
      !multi.test(d.Notes + ' ' + d['Qualify or Disqualify Code'])
    )
      sale.purchase_price_amount = amount(price)
    // The same deed can be listed twice, with blank party fields on one card.
    // Never count the same conveyance twice or merge contradictory facts.
    if (old) {
      for (const [k, v] of Object.entries(d)) {
        if (!v || v === ':') continue
        if (old.details[k] && old.details[k] !== ':' && old.details[k] !== v)
          throw Error('Conflicting repeated deed')
        old.details[k] = v
      }
      if (JSON.stringify(old.sale) !== JSON.stringify(sale)) throw invalidSourceRecord;
      await link('sales_history_has_source_http_request', ref, 'source_http_request_' + key)
    } else {
      seenSales.set(identity, { ref, details: { ...d }, sale })
      await entity('sales_history', ref, sale, key, 'profileall')
    }
    if (!old) await link('property_has_sales_history', 'property', ref)
    const deed = {}
    if (/^\d+$/.test(book) && /^\d+$/.test(page)) {
      deed.book = book
      deed.page = page
    }
    const num = d['Instrument No']
    if (num && /^[A-Z0-9-]+$/.test(num) && !/^0+$/.test(num)) deed.instrument_number = num
    const type = {
      GW: 'Warranty Deed',
      WD: 'Warranty Deed',
      QC: 'Quitclaim Deed',
      SW: 'Special Warranty Deed',
    }[instrument.split(' ')[0]]
    if (type) deed.deed_type = type
    if (Object.keys(deed).length) {
      const doc = 'deed_' + i
      await entity('deed', doc, deed, key)
      await link('sales_history_has_deed', ref, doc)
      await link('deed_has_file', doc, 'file_' + key)
    }
    for (const name of new Set([grantor, grantee])) await party(name, key, ref)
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
