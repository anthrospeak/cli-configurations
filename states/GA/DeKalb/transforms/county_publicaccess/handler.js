import * as cheerio from 'cheerio'
const rootPages = {
  land: 'land',
  values: 'value_history',
  profile: 'dek_profile',
  exemptions: 'dek_exemptions',
  sales: 'dek_sales',
  residential: 'residential',
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const suffixes =
  'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
    ' ',
  )
function street(line, city, state, postal, unit) {
  const match = /^([1-9]\d*) (.+)$/.exec(line)
  const zip = /^([0-9]{5})(?:-(\d{4})?)?$/.exec(postal)
  const bad =
    /^(?:NONE|N\/?A|NO ADDRESS|NULL|UNKNOWN|UNASSIGNED|UNNAMED|UNINCORPORATED|TBD|VACANT|NOT AVAILABLE|NO NAME|NOT ASSIGNED|UNDEFINED|TBA|NO STREET|NOT FOUND|NOT APPLICABLE)$/i
  if (
    !match ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    bad.test(city) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  const tokens = match[2].split(' ')
  const dir = (x) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some(dir) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|FLOOR|PO BOX)\b|#/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function table($, name) {
  const el = $('table[id="' + name + '"]')
  if (el.length !== 1) throw Error('Missing or duplicate ' + name)
  return el
}
function fields($, name) {
  const data = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, el) => {
      const key = clean($(el).children('td.DataletSideHeading').text())
      if (!key) return
      const cell = $(el).children('td.DataletData')
      if (key in data || cell.length !== 1) throw Error('Conflicting ' + name + ' field ' + key)
      cell.find('br').replaceWith(key === 'Current Owner Address' ? ' | ' : ' ')
      data[key] = clean(cell.text())
    })
  return data
}
function rows($, name, headers) {
  const el = table($, name)
  el.find('td.DataletTopHeading br').replaceWith(' ')
  const read = (nodes) => nodes.toArray().map((td) => clean($(td).text()))
  if (read(el.find('td.DataletTopHeading')).join('|') !== headers)
    throw Error('Unexpected ' + name + ' headings')
  const list = []
  el.find('tr').each((_, tr) => {
    const cells = read($(tr).children('td.DataletData'))
    if (!cells.length) {
      if (!$(tr).find('td.DataletTopHeading').length && clean($(tr).text()))
        throw Error('Unrecognized ' + name + ' row')
      return
    }
    if (cells.length !== headers.split('|').length) throw Error('Incomplete ' + name + ' row')
    list.push(cells)
  })
  if (!list.length) throw Error('No ' + name + ' records')
  return list
}
function amount(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(raw)) throw Error('Invalid dollar amount')
  return Number(raw.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, ...keys) {
    await writeJson(name, value)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  const data = {},
    captures = input.captures.captures
  const pages = { ...rootPages }
  for (let n = 2; n <= captures.length - 5; n++) pages['sale' + n] = 'dek_sales'
  if (captures.length !== Object.keys(pages).length) throw invalidSourceRecord;
  let id, streetLine, year
  for (const [key, mode] of Object.entries(pages)) {
    const req = captures.find((c) => c.name === key)?.request
    const q = req?.multiValueQueryString
    const card = /^sale(\d+)$/.exec(key)?.[1]
    if (
      card &&
      (q.card?.[0] !== card ||
        q.taxyr?.[0] !== year ||
        q.jur?.[0] !== '000' ||
        q.item?.[0] !== '1' ||
        q.items?.[0] !== '1' ||
        !/^1\|\d+\|?$/.test(q.State?.[0]) ||
        Object.values(q).some((a) => a.length !== 1))
    )
      throw invalidSourceRecord;
    if (
      req?.url !== 'https://publicaccess.dekalbtaxga.gov/datalets/datalet.aspx' ||
      req.method !== 'GET' ||
      Object.keys(q).length !== (card ? 9 : 3) ||
      q.mode.length !== 1 ||
      q.mode[0] !== mode ||
      q.UseSearch.length !== 1 ||
      q.UseSearch[0] !== 'no' ||
      q.pin.length !== 1 ||
      !/^\d{2} \d{3} \d{2} \d{3}$/.test(q.pin[0])
    )
      throw invalidSourceRecord;
    id ??= q.pin[0]
    const $ = cheerio.load(await readCapture(key))
    data[key] = $
    const line = clean($('td.DataletHeaderBottom[align=right]').text())
    streetLine ??= line
    year ??= $('#hdXTaxYr').attr('value')
    if (
      /^(?:0+|9+)$/.test(id.replace(/ /g, '')) ||
      /withheld by request|\bTEST PARCEL\b/i.test($('td.DataletHeaderBottom,.holder').text())
    )
      throw invalidSourceRecord;
    if (
      q.pin[0] !== id ||
      clean($('td.DataletHeaderTop').text()) !== 'PARID: ' + id ||
      !line ||
      streetLine !== line ||
      !/^\d{4}$/.test(year) ||
      Object.entries({ hdPin: id, hdXPin: id, hdMode: mode.toUpperCase(), hdXTaxYr: year }).some(
        ([field, v]) =>
          $('input[id="' + field + '"]').length !== 1 || $('#' + field).attr('value') !== v,
      )
    )
      throw invalidSourceRecord;
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    const doc = input.capture_documents?.[key]
    if (doc) await link('source_http_request_has_source_document', source, doc)
    const original_url =
      req.url +
      '?' +
      Object.entries(q)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&')
    await entity('file', 'file_' + key, { name: 'DeKalb County ' + key, original_url }, key)
  }
  const parcel = fields(data.land, 'Parcel')
  if (parcel['Parcel ID'] !== id || parcel.Address !== streetLine || !('Unit' in parcel))
    throw invalidSourceRecord;
  const address = {
    ...street(parcel.Address, parcel.City, 'GA', parcel['Zip Code'], parcel.Unit),
    county_name: 'DeKalb',
  }
  await entity('normalized_address', 'normalized_address', address, 'land')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    zoning: parcel.Zoning === '-' ? null : parcel.Zoning || null,
  }
  if (/\bRESIDENTIAL\b/.test(parcel.Class)) property.property_usage_type = 'Residential'
  if (/^\d+$/.test(parcel['Living Units']))
    property.number_of_units = Number(parcel['Living Units'])
  const home = data.residential
  const dwelling =
    clean(home('.holder').text()) !== '-- No Data --' ? fields(home, 'Residential Structure') : null
  if (dwelling) {
    property.property_structure_built_year = Number(dwelling['Year Built'])
    if (/^\d{4}$/.test(dwelling['Effective Year']))
      property.property_effective_built_year = Number(dwelling['Effective Year'])
    if (dwelling['% Complete'] === '100') property.build_status = 'Improved'
  }
  await entity('property', 'property', property, ...(dwelling ? ['land', 'residential'] : ['land']))
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'land')
  await link('property_has_parcel', 'property', 'parcel')
  const land = fields(data.land, 'Land')
  const info = fields(data.profile, 'Parcel Information')
  if (data.land('a.NavArrows[title="next page"]').length)
    throw Error('Multiple land cards are unsupported')
  if (
    land['Line Number'] !== '1' ||
    Number(info.Acres) !== Number(land.Acres) ||
    land.Zoning !== parcel.Zoning ||
    info.Zoning !== parcel.Zoning ||
    info['Property Class'] !== parcel.Class ||
    !(Number(land.Acres) > 0) ||
    !/^\d+$/.test(land['Square Feet'])
  )
    throw invalidSourceRecord;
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
  lot.lot_area_sqft = Number(land['Square Feet'])
  lot.lot_size_acre = Number(land.Acres)
  await entity('lot', 'lot', lot, 'land')
  await link('property_has_lot', 'property', 'lot')

  async function party(name, key, tag) {
    if (!name || /^(?:\*|KNA |FKA |TRUSTEE$|UNKNOWN$|NONE$)/.test(name)) return
    if (
      /\b(?:LLC|INC|CORP|LTD|COMPANY|CORPORATION|BANK|ASSOCIATES|ENTERPRISES|TRUST|LP)\b/.test(name)
    ) {
      const ref = 'company_' + tag
      await entity('company', ref, { name, sunbiz_document_number: null }, key)
      return ['company', ref]
    }
    // The register reports surname first. Skip uncertain roles and combined names.
    const words = name.replace(/ (?:BY ATTY|OR)$/, '')
    if (
      !/^[A-Z'-]+(?: [A-Z'-]+\.?){1,2}$/.test(words) ||
      /\b(?:AND|OR|ET AL|JR|SR|II|III|ESTATE|HEIRS|TRUSTEE|MORTGAGE)\b/.test(words)
    )
      return
    const [last_name, first_name, middle_name = null] = words
      .toLowerCase()
      .replace(/\./g, '')
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
      .split(' ')
    const ref = 'person_' + tag
    await entity(
      'person',
      ref,
      {
        first_name,
        last_name,
        middle_name,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      key,
    )
    return ['person', ref]
  }
  const owners = fields(data.profile, 'Owner information')
  if (
    !owners.Owner ||
    owners.Owner !== clean(data.profile('td.DataletHeaderBottom[align=left]').text())
  )
    throw Error('Missing or conflicting owner')
  const postal = /^(\d+ .+) \| ([A-Z '\-]+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(
    owners['Current Owner Address'],
  )
  let mail
  if (postal) {
    // Use the published line break, so multiword mailing cities remain intact.
    try {
      mail = street(postal[1], postal[2], postal[3], postal[4])
    } catch {}
  }
  if (mail) await entity('normalized_address', 'normalized_address_mail', mail, 'profile')
  for (const [i, value] of [owners.Owner, owners['Co-Owner']].entries()) {
    const p = await party(value, 'profile', 'owner_' + i)
    if (!p) continue
    await link(p[0] + '_has_property', p[1], 'property')
    if (mail) await link(p[0] + '_has_mailing_address', p[1], 'normalized_address_mail')
  }
  if (dwelling) {
    const r = dwelling
    if (
      r['Building #'] !== '1' ||
      r['Built As'] !== info['Built As'] ||
      !/^\d{4}$/.test(r['Year Built'])
    )
      throw invalidSourceRecord;
    const complete = r['% Complete'] === '100'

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
    if (/ - RANCH$/.test(r['Built As'])) structure.architectural_style_type = 'Ranch'
    structure.exterior_wall_material_primary =
      { '2 - BRICK': 'Brick', '5 - STUCCO': 'Stucco' }[r.Construction] || null
    if (structure.architectural_style_type || structure.exterior_wall_material_primary) {
      await entity('structure', 'structure', structure, 'residential')
      await link('property_has_structure', 'property', 'structure')
    }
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
    if (/CENTRAL WITH A\/C/.test(r.AC)) utility.cooling_system_type = 'CentralAir'
    if (/^\d+$/.test(r['Total Fixtures']))
      utility.plumbing_fixture_count = Number(r['Total Fixtures'])
    if (utility.cooling_system_type || utility.plumbing_fixture_count != null) {
      await entity('utility', 'utility', utility, 'residential')
      await link('property_has_utility', 'property', 'utility')
    }
    const layout = {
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
    let index = 0
    async function space(type, i, area = null) {
      const name = 'layout_' + ++index
      const value = {
        ...layout,
        space_type: type,
        space_type_index: String(i),
        size_square_feet: area,
        building_number: Number(r['Building #']),
        is_exterior: false,
        is_finished: true,
      }
      if (type === 'Living Area') value.livable_area_sq_ft = area
      await entity('layout', name, value, 'residential')
      await link('property_has_layout', 'property', name)
    }
    // Limit completed interior spaces to habitable rooms and explicitly finished additions.
    if (complete) {
      if (r['Living Area']) await space('Living Area', 1, amount(r['Living Area']))
      for (const [field, type] of [
        ['Bedrooms', 'Bedroom'],
        ['Full Baths', 'Full Bathroom'],
        ['Half Baths', 'Half Bathroom / Powder Room'],
      ]) {
        if (!/^\d{1,2}$/.test(r[field])) throw Error('Ambiguous room count')
        for (let i = 1; i <= Number(r[field]); i++) await space(type, i)
      }
    }
    if (home('table[id="Additions"]').length) {
      const counts = {}
      for (const [, description, area] of rows(
        home,
        'Additions',
        'Addition Number|Description|Area',
      )) {
        const type = /FINISH BASEMENT/.test(description)
          ? 'Basement'
          : /ATTIC FIN/.test(description)
            ? 'Attic'
            : null
        if (type) await space(type, (counts[type] = (counts[type] || 0) + 1), amount(area))
      }
    }
  }

  await link('property_has_address', 'property', 'normalized_address')
  for (const key of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + key)
  // The schema requires this edge. The parcel page does not report PLSS coordinates.
  await entity(
    'location',
    'location',
    { block: null, township: null, range: null, section: null },
    'land',
  )
  await link('property_has_location', 'property', 'location')
  const sales = rows(
    data.sales,
    'Sales',
    'Sale Date|Price|Tran Code|Grantor|Grantee|Instrument|Book/Page',
  )
  const detail = fields(data.sales, 'Sales Detail')
  const count = /Sales Detail\s*1 of (\d+)\s/.exec(
    clean(data.sales('.holder').text().replace(/\s+/g, ' ')),
  )
  if (captures.length !== sales.length + 5 || !count || Number(count[1]) !== sales.length)
    throw invalidSourceRecord;
  if (
    !sales.some(
      ([date, price, , seller, buyer, , book]) =>
        detail['Sale Date'] === date &&
        detail['Seller 1'] === seller &&
        detail['Buyer 1'] === buyer &&
        Boolean(detail.Price) === Boolean(price) &&
        (!price || amount(detail.Price) === amount(price)) &&
        detail.Book + ' / ' + detail.Page === book,
    )
  )
    throw invalidSourceRecord;
  // The register can reorder transfers with the same date between page views.
  const signature = (list) => JSON.stringify(list.map((row) => JSON.stringify(row)).sort())
  const register = signature(sales)
  const cards = new Map()
  for (let n = 1; n <= sales.length; n++) {
    const key = n === 1 ? 'sales' : 'sale' + n
    const d = fields(data[key], 'Sales Detail')
    const ref = d.Book + ' / ' + d.Page
    if (!d.Book || !d.Page || cards.has(ref)) throw Error('Missing or duplicate deed reference')
    cards.set(ref, key)
  }
  for (const [i, row] of sales.entries()) {
    const [date, price, code] = row
    const iso = date.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (!/^\d{4}-\d\d-\d\d$/.test(iso) || new Date(iso).toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
    const transfer = { ownership_transfer_date: iso }
    // A multiple-parcel price is not allocated to this property.
    if (price && !/multiple parcel/i.test(code)) transfer.purchase_price_amount = amount(price)
    const ref = 'sales_history_' + i
    await entity('sales_history', ref, transfer, 'sales')
    await link('property_has_sales_history', 'property', ref)
    const key = cards.get(row[6])
    if (!key) throw Error('Missing deed detail')
    cards.delete(row[6])
    const $ = data[key]
    const detail = fields($, 'Sales Detail')
    const page = /Sales Detail\s*(\d+) of (\d+)\s/.exec(clean($('.holder').text()))
    if (
      !page ||
      Number(page[1]) !== (key === 'sales' ? 1 : Number(key.slice(4))) ||
      Number(page[2]) !== sales.length ||
      detail['Sale Date'] !== date ||
      detail['Seller 1'] !== row[3] ||
      detail['Buyer 1'] !== row[4] ||
      !!detail.Price !== !!price ||
      (price && amount(detail.Price) !== amount(price)) ||
      clean(detail.Book + ' / ' + detail.Page) !== row[6] ||
      signature(
        rows($, 'Sales', 'Sale Date|Price|Tran Code|Grantor|Grantee|Instrument|Book/Page'),
      ) !== register
    )
      throw invalidSourceRecord;
    if (key !== 'sales')
      await link('sales_history_has_source_http_request', ref, 'source_http_request_' + key)
    if (detail.Book && detail.Page) {
      const deed = { book: detail.Book, page: detail.Page }
      const kind = {
        'WD - WARRANTY DEED': 'Warranty Deed',
        'QC - QUIT CLAIM DEED': 'Quitclaim Deed',
      }[row[5]]
      if (kind) deed.deed_type = kind
      const name = 'deed_' + i
      await entity('deed', name, deed, key)
      await link('sales_history_has_deed', ref, name)
      await link('deed_has_file', name, 'file_' + key)
    }
    const names = new Set()
    for (const role of ['Buyer', 'Seller']) {
      const first = detail[role + ' 1'],
        second = detail[role + ' 2']
      if (first && /^(?:CORPORATION|INC|LLC|LTD|DEVELOPMENT)$/.test(second))
        names.add(first + ' ' + second)
      else {
        names.add(first)
        names.add(second)
      }
    }
    let n = 0
    for (const name of names) {
      const p = await party(name, key, 'transfer_' + i + '_' + ++n)
      if (p) await link('sales_history_has_' + p[0], ref, p[1])
    }
  }
  const appraised = rows(data.values, 'Appraised Values', 'Tax Year|Class|Land|Building|Total')
  const assessed = rows(data.values, 'Assessed Values', 'Tax Year|Class|Taxable Value')
  const bills = rows(
    data.profile,
    'Tax (Penalties and Interest Included through Current Date)',
    'Year|Cycle|Billed|Paid|Due',
  )
  function byYear(list) {
    const result = new Map()
    for (const row of list) {
      if (!/^\d{4}$/.test(row[0]) || result.has(row[0]))
        throw invalidSourceRecord;
      result.set(row[0], row)
    }
    return result
  }
  const assessment = byYear(assessed)
  const billTotal = bills.pop()
  if (
    billTotal[0] !== 'Total:' ||
    Math.round(amount(billTotal[2]) * 100) !==
      bills.reduce((s, r) => s + Math.round(amount(r[2]) * 100), 0)
  )
    throw invalidSourceRecord;
  const billed = byYear(bills)
  if (billed.size !== appraised.length || assessment.size !== appraised.length)
    throw Error('Incomplete assessment or billing history')
  const code = fields(data.profile, 'Parcel Information')['Exemption Codes']?.split('/')[0].trim()
  const exempt = clean(data.exemptions('.holder').text()) !== '-- No Data --'
  if (!billed.has(year) || code === undefined || Boolean(code) !== exempt)
    throw invalidSourceRecord;
  if (exempt) {
    const summary = rows(
      data.exemptions,
      'Exemption Summary',
      'Homestead Code|Homestead Exemption|Year Applied|Base Year|Frozen Base Value|Const. Exempt Amt|HOST/DME Exempt Amt|Freeze Exempt Amt|Total Exempt Amt',
    )
    if (
      summary.length !== 2 ||
      summary[0][0] !== code ||
      summary[1][0] !== 'Total:' ||
      summary[0][8] !== summary[1][8] ||
      Number(summary[0][2]) > Number(year)
    )
      throw invalidSourceRecord;
    await entity(
      'tax_exemption',
      'tax_exemption',
      {
        tax_year: Number(year),
        exemption_type: 'Homestead',
        exemption_value: amount(summary[0][8]),
      },
      'exemptions',
    )
  }
  await entity(
    'tax_jurisdiction',
    'tax_jurisdiction',
    { jurisdiction_name: 'DeKalb County', jurisdiction_type: 'County' },
    'profile',
  )
  if (exempt) await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')

  for (const [y, [, cls, land, building, total]] of byYear(appraised)) {
    const a = assessment.get(y),
      b = billed.get(y)
    if (
      !a ||
      a[1] !== cls ||
      !b ||
      b[1] !== 'County' ||
      amount(land) + amount(building) !== amount(total)
    )
      throw invalidSourceRecord;
    // The Assessed Values table gives the gross assessment, before exemptions.
    const value = {
      tax_year: Number(y),
      property_building_amount: amount(building),
      property_land_amount: amount(land),
      property_market_value_amount: amount(total),
      property_assessed_value_amount: amount(a[2]),
      yearly_tax_amount: amount(b[2]),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const ref = 'tax_' + y
    await entity('tax', ref, value, 'values', 'profile')
    await link('property_has_tax', 'property', ref)
    await link('tax_has_tax_jurisdiction', ref, 'tax_jurisdiction')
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
