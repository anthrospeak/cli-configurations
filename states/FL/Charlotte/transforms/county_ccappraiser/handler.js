import { load } from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const unknown =
  /\b(?:TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|N A|NA|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NO STREET|NO LOCATION|NO SITUS|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|UNLISTED|EXEMPT|WITHHELD|CONFIDENTIAL|REDACTED|RESTRICTED|VACANT|MULTIPLE|PO BOX|PRIVATE|PENDING|TEST|INVALID|X{2,})\b/
function address(line, locality) {
  const city = upper(locality).match(/^([A-Z][A-Z '-]+) (33[89]\d\d|342\d\d)(?:-(\d{4}))?$/)
  const street = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:- )?(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
    )
  if (
    !city ||
    !street ||
    unknown.test(upper(line + ' ' + locality)) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|OR|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(street[3]) ||
    !/[A-Z]/.test(street[3]) ||
    /^0+$/.test(street[6] || '')
  )
    throw invalidSourceRecord;
  const suffix = street[4] === 'AV' ? 'AVE' : street[4]
  return {
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    route_number: null,
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    state_code: 'FL',
    county_name: 'Charlotte',
    country_code: 'US',
  }
}
const base = 'https://www.ccappraiser.com/'
const text = (node) => clean(node.text())
function parcel(id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{12}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function card($, id) {
  parcel(id)
  if (
    text($('h1')) !== 'Property Record Information for ' + id ||
    text($('title')) !==
      'Charlotte County Property Appraiser - Real Property Record Card for ' + id ||
    $('meta[name="description"]').attr('content') !==
      'Charlotte County Property Appraiser - Real Property Record Card for Parcel ' + id
  )
    throw invalidSourceRecord;
  function field(label) {
    const labelNode = $('strong').filter((_, el) => text($(el)) === label + ':')
    if (labelNode.length !== 1) throw Error('Missing or repeated ' + label)
    return text(labelNode.parent().next())
  }
  if (
    $('strong')
      .filter((_, el) => text($(el)) === 'Property Address:')
      .parent()
      .next()
      .find('br').length > 1
  )
    throw invalidSourceRecord;
  const site = address(field('Property Address'), field('Property City & Zip'))
  const use = upper(field('Current Use'))
  if (use.includes('CONDOMINIUM') && !site.unit_identifier) throw invalidSourceRecord;
  return { site, use, field }
}
function years($) {
  const result = []
  $('input[onclick]').each((_, node) => {
    const year = $(node)
      .attr('onclick')
      .match(/RPSearchValueHistory\.asp\?yr=(\d{4})'/)?.[1]
    if (year) result.push(year)
  })
  if (new Set(result).size !== result.length || result.some((y) => !/^20\d\d$/.test(y)))
    throw Error('Ambiguous tax history links')
  return result
}
function amount(s) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(s))
    throw Error('Malformed dollar amount ' + s)
  return Number(s.slice(1).replace(/,/g, ''))
}
function rows($, table, header) {
  if (table.length !== 1) throw Error('Missing or repeated table: ' + header)
  const data = []
  table.find('tr').each((_, el) => {
    const cells = $(el).children('th,td')
    data.push({ cells, values: cells.toArray().map((c) => text($(c))) })
  })
  if (
    data.shift()?.values.join('|') !== header ||
    data.some((r) => r.values.length !== header.split('|').length)
  )
    throw Error('Changed columns: ' + header)
  return data
}
function table($, title, header) {
  const found = $('table').filter((_, t) => text($(t).find('caption')) === title)
  return found.length ? rows($, found, header).map((r) => r.values) : []
}
function date(value) {
  const m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m || +m[3] < 1800) throw Error('Invalid transfer date')
  const iso = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = parcel(captures[0]?.request?.multiValueQueryString?.acct?.[0])
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = (name) => 'source_http_request_' + name.replace('-', '_')
  async function emit(type, fields, name = type, origin = 'card') {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, source(origin))
  }
  const docs = new Map()
  for (const { name, request } of captures) {
    const main = name === 'card'
    const query = request?.multiValueQueryString
    const key = main ? 'acct' : 'yr'
    if (
      docs.has(name) ||
      (!main && !/^year-20\d\d$/.test(name)) ||
      request?.method !== 'GET' ||
      request.url !== base + (main ? 'show_parcel.asp' : 'RPSearchValueHistory.asp') ||
      Object.keys(query || {}).join() !== key ||
      !Array.isArray(query[key]) ||
      query[key].length !== 1 ||
      query[key][0] !== (main ? id : name.slice(5))
    )
      throw invalidSourceRecord;
    docs.set(name, load(await readCapture(name)))
    await writeJson(source(name), request)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
  }
  const $ = docs.get('card')
  const { site, use, field } = card($, id)
  await emit('normalized_address', site)
  const url = base + 'show_parcel.asp?acct=' + id
  if (input.captures.sourceUrl !== url) throw invalidSourceRecord;
  await emit('file', { name: 'Charlotte property record ' + id, original_url: url })
  const legalNode = $('strong').filter((_, n) => text($(n)) === 'Long Legal:')
  if (legalNode.length !== 1) throw Error('Ambiguous legal description')
  const legal = text(legalNode.parent()).replace(/^Long Legal:\s*/, '')
  const str = field('Section/Township/Range').match(/^(\d\d?)-(\d\d)-(\d\d)$/)
  const plat = legal.match(
    /^([A-Z][A-Z '-]+?) (?:SEC|UN|PHASE)\s*\d+ (?:BLK\s*(\d+) )?(?:LT|LOT)\s*(\d+)\b(?!\s*(?:&|AND|THRU|-))/,
  )
  await emit('location', {
    section: str?.[1] || null,
    township: str?.[2] || null,
    range: str?.[3] || null,
    block: plat?.[2] || null,
    lot: plat?.[3] || null,
  })
  const buildings = table(
    $,
    'Building Information',
    'Building Number|Description|Quality|Building Use|Year Built|Year Cond|Floors|Rooms|Bedrooms|Plumbing Fixtures|Area|A/C Area|Total Area',
  )
  if (new Set(buildings.map((b) => b[0])).size !== buildings.length)
    throw Error('Repeated building number')
  const residential = buildings.filter((b) =>
    /SINGLE FAMILY|MODULAR HOME|MOBILE HOME|DUPLEX|TOWNHOUSE/i.test(b[1]),
  )
  const main =
    buildings.length === 1 ? buildings[0] : residential.length === 1 ? residential[0] : null
  const year = (s) => (/^(?:18|19|20)\d\d$/.test(s) ? +s : undefined)
  const single = /SINGLE FAMILY/.test(use)
  const condo = /CONDOMINIUM/.test(use)
  const vacant = /^VACANT\b/.test(use)
  const propertyType = vacant
    ? 'VacantLand'
    : condo
      ? 'Condominium'
      : single
        ? 'SingleFamily'
        : /DUPLEX/.test(use)
          ? 'Duplex'
          : /TOWNHOUSE/.test(use)
            ? 'Townhouse'
            : /MOBILE HOME/.test(use)
              ? 'MobileHome'
              : buildings.length
                ? 'Building'
                : 'LandParcel'
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: propertyType,
    subdivision: plat?.[1],
    property_usage_type:
      /RESIDENTIAL|SINGLE FAMILY|DUPLEX|TOWNHOUSE|MOBILE HOME|RESIDENTIAL CONDOMINIUM/.test(use)
        ? 'Residential'
        : /COMMERCIAL/.test(use)
          ? 'Commercial'
          : /GRAZINGLAND/.test(use)
            ? 'GrazingLand'
            : undefined,
    ownership_estate_type: condo ? 'Condominium' : undefined,
    structure_form: /MODULAR HOME/.test(use)
      ? 'Modular'
      : /MOBILE HOME/.test(use)
        ? 'MobileHome'
        : /DUPLEX/.test(use)
          ? 'Duplex'
          : undefined,
    property_structure_built_year: year(main?.[4]),
    property_effective_built_year: year(main?.[5]),
    zoning: field('Zoning Code') || undefined,
    build_status:
      vacant && !buildings.length
        ? 'VacantLand'
        : year(main?.[4]) && !vacant
          ? 'Improved'
          : undefined,
    area_under_air: main && /^[1-9]\d+$/.test(main[11]) ? main[11] : undefined,
    total_area:
      buildings.length && buildings.every((b) => /^[1-9]\d+$/.test(b[12]))
        ? String(buildings.reduce((sum, b) => sum + Number(b[12]), 0))
        : undefined,
  })
  for (const [type, name] of [
    ['address', 'normalized_address'],
    ['location', 'location'],
    ['file', 'file'],
  ])
    await link('property_has_' + type, 'property', name)
  const saleTable = $('table').filter((_, t) => text($(t).find('th').first()) === 'Date')
  const sales = saleTable.length
    ? rows(
        $,
        saleTable,
        'Date|Book/Page|Instrument Number|Selling Price|Sales code|Qualification/Disqualification Code',
      )
    : []

  if (
    !sales.length &&
    $('h2')
      .toArray()
      .some((node) => text($(node)) === 'Sales Information')
  )
    throw invalidSourceRecord;
  const instruments = new Set()
  for (const [index, { cells, values }] of sales.entries()) {
    const [day, ref, number, price, code] = values
    const when = date(day)
    const bookPage = ref.match(/^(\d+)\/(\d+)$/)
    const instrument = /^0*$/.test(number) ? undefined : number
    if (
      (instrument && (!/^\d+$/.test(instrument) || instruments.has(instrument))) ||
      (ref && !bookPage)
    )
      throw invalidSourceRecord;
    if (instrument) instruments.add(instrument)
    const urls = cells
      .find('a')
      .toArray()
      .map((n) => $(n).attr('href'))
      .filter((u) =>
        u?.startsWith(
          'https://recording.charlotteclerk.com/Render/ViewPADocument?inApp=PA&inDocumentId=',
        ),
      )
    if (new Set(urls).size > 1) throw Error('Conflicting recorded document links')
    const value = price ? amount(price) : undefined
    const sale = 'sales_history_' + index
    await emit(
      'sales_history',
      {
        ownership_transfer_date: when,
        purchase_price_amount: /MULTI/i.test(code) ? undefined : value,
      },
      sale,
    )
    await link('property_has_sales_history', 'property', sale)
    if (index && when > date(sales[0].values[0])) throw invalidSourceRecord;
    const book = bookPage && !/^0+$/.test(bookPage[1]) ? bookPage[1] : undefined
    const page = bookPage && !/^0+$/.test(bookPage[2]) ? bookPage[2] : undefined
    const file = 'file_sale_' + index
    await emit(
      'file',
      {
        name:
          'Charlotte sale ' +
          when +
          (instrument ? ' instrument ' + instrument : '') +
          (book && page ? ' book ' + book + ' page ' + page : ''),
        original_url: urls[0] || url,
      },
      file,
    )
    await link('property_has_file', 'property', file)
    if (book || page || instrument) {
      const deed = 'deed_' + index
      await emit('deed', { book, page, instrument_number: instrument }, deed)
      await link('sales_history_has_deed', sale, deed)
      await link('deed_has_file', deed, file)
    }
  }
  function roll(doc, year, cardView) {
    const found = doc('table').filter((_, el) =>
      /Tax Roll Values/.test(text(doc(el).find('caption'))),
    )
    if (!found.length && cardView && /valued with parcel/i.test(text(doc('body')))) return null
    const caption = text(found.find('caption'))
    if (!caption.startsWith(year + ' ') || !caption.endsWith('as of January 1, ' + year))
      throw invalidSourceRecord;
    const data = rows(doc, found, (cardView ? 'Approach' : '') + '|County|City|School|Other')
    if (data.length < 3) throw Error('Incomplete roll')
    if (data.every((r) => r.values.slice(1).every((v) => !v))) return null
    const totals = {},
      relief = []
    for (const {
      values: [label, ...columns],
    } of data) {
      const kind = label.match(/\b(Just Value|Assessed Value|Taxable Value|Exemption)\b/)?.[1]
      if (!kind) throw Error('Unknown tax row ' + label)
      const amounts = columns.map(amount)
      if (kind === 'Exemption') relief.push({ label, amounts })
      else if (totals[kind]) throw Error('Duplicate valuation')
      else totals[kind] = amounts
    }
    const market = totals['Just Value'],
      assessed = totals['Assessed Value'],
      taxable = totals['Taxable Value']
    if (
      !market ||
      !assessed ||
      !taxable ||
      taxable.some((v, i) => v + relief.reduce((sum, r) => sum + r.amounts[i], 0) !== assessed[i])
    )
      throw Error('Inconsistent assessment and exemption totals')
    return { market, assessed, taxable, relief }
  }
  const initial = years($)
  if (initial.length !== 1 || !docs.has('year-' + initial[0])) throw invalidSourceRecord;
  const current = initial[0]
  const linked = years(docs.get('year-' + current))
  if (!linked.includes(current) || docs.size !== linked.length + 1)
    throw Error('Incomplete history captures')
  const summary = roll($, current, true)
  for (const year of linked) {
    const key = 'year-' + year,
      doc = docs.get(key)
    if (!doc || text(doc('h1')) !== 'Value History for ' + id + ' for the ' + year + ' Tax Roll')
      throw invalidSourceRecord;
    const data = roll(doc, year, false)
    if (
      year === current &&
      (!!summary !== !!data ||
        (data &&
          ['market', 'assessed', 'taxable'].some((k) => summary[k].join() !== data[k].join())))
    )
      throw invalidSourceRecord;
    if (!data) continue
    const { market, assessed, taxable } = data,
      tax = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: +year,
        property_market_value_amount: market[0],
        property_assessed_value_amount: assessed[0],
        property_exemption_amount: assessed[0] - taxable[0],
        property_taxable_value_amount: taxable[0],
        county_taxable_value_amount: taxable[0],
        city_taxable_value_amount: taxable[1],
        school_taxable_value_amount: taxable[2],
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      tax,
      key,
    )
    await link('property_has_tax', 'property', tax)
    await link('tax_has_source_http_request', tax, source('card'))

    if (year === current && summary.relief.length) {
      const exemptions = summary.relief
      for (const [i, kind] of ['County', 'Municipal', 'School District'].entries()) {
        const jurisdiction = 'tax_jurisdiction_' + i
        await emit('tax_jurisdiction', { jurisdiction_type: kind }, jurisdiction)
        await link('tax_has_tax_jurisdiction', tax, jurisdiction)
        for (const [j, row] of exemptions.entries()) {
          if (!row.amounts[i]) continue
          const name = 'tax_exemption_' + i + '_' + j
          const exemption_type = /Additional Homestead/i.test(row.label)
            ? 'Add. Homestead'
            : /Homestead/i.test(row.label)
              ? 'Homestead'
              : /Widow|Veteran|Disability/i.test(row.label)
                ? 'Wid/Vet/Dis'
                : /Senior/i.test(row.label)
                  ? 'Senior'
                  : null
          await emit(
            'tax_exemption',
            { tax_year: +year, exemption_type, exemption_value: row.amounts[i] },
            name,
          )
          await link('tax_jurisdiction_has_tax_exemption', jurisdiction, name)
        }
      }
    }
  }

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const land = table(
    $,
    'Land Information',
    'Line|Description|Land Use|Zoning|Unit Type|Units|Acreage|Land Value',
  )
  const improvements = table($, 'Land Improvement Information', 'Code|Description|Size')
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
  // Zero acres in a LOT row is a placeholder; never use land price as acreage.
  if (land.length && land.every((r) => /^\d+(?:\.\d+)?$/.test(r[6]) && +r[6] > 0)) {
    const acres = land.reduce((sum, r) => sum + Number(r[6]), 0)
    lot.lot_size_acre = acres
    lot.lot_area_sqft = Math.round(acres * 43560)
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  }
  for (const [, description, size] of improvements) {
    const m = description.match(/^(Driveway|Paving) - (Asphalt|Concrete|Gravel) \(sq\. Ft\.\)$/)
    if (!m) continue
    if (m[1] === 'Driveway') lot.driveway_material = m[2]
    else if (/^\d+$/.test(size)) {
      lot.paving_type = m[2]
      lot.paving_area_sqft = Number(size)
    }
  }
  if (field('Waterfront') === 'YES') lot.view = 'Waterfront'
  if (lot.view || lot.lot_size_acre || lot.driveway_material || lot.paving_type) {
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (buildings.length) {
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
    structure.number_of_buildings = buildings.length
    if (main && /^[1-9]\d*$/.test(main[6])) structure.number_of_stories = Number(main[6])
    const components = table(
      $,
      'Building Component Information',
      'Bld #|Code|Description|Category|Area|Type',
    )
    let hasGarage = false
    for (const [building, , description, category, size] of components) {
      if (!buildings.some((b) => b[0] === building)) throw Error('Unknown building reference')
      if (building !== main?.[0]) continue
      if (category === 'Roofing') {
        if (/^Metal\b/i.test(description)) structure.roof_material_type = 'Metal'
        if (/Shingle/i.test(description)) structure.roof_material_type = 'Shingle'
      }
      if (description === 'Masonry, Stucco on Block')
        structure.exterior_wall_material_primary = 'Stucco'
      if (/^Slab on Grade/.test(description) && +size > 0)
        structure.foundation_type = 'Slab on Grade'
      // Only pair a garage with its explicit, full-area finish line.
      if (
        description === 'Attached Garage (SF)' &&
        +size > 0 &&
        components.filter((r) => r[0] === building && r[2] === description).length === 1 &&
        components.some(
          (r) => r[0] === building && r[2] === 'Garage Finish, Attached (SF)' && r[4] === size,
        )
      ) {
        const garage = {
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
        Object.assign(garage, {
          space_type: 'Attached Garage',
          space_type_index: '1',
          size_square_feet: +size,
          is_finished: true,
          is_exterior: false,
        })
        await emit('layout', garage)
        await link('property_has_layout', 'property', 'layout')
        hasGarage = true
      }
    }
    await emit('structure', structure)
    if (hasGarage) await link('layout_has_structure', 'layout', 'structure')
    await link('property_has_structure', 'property', 'structure')
    if (buildings.every((b) => /^\d+$/.test(b[9]))) {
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
      utility.plumbing_fixture_count = buildings.reduce((sum, b) => sum + Number(b[9]), 0)
      await emit('utility', utility)
      await link('property_has_utility', 'property', 'utility')
    }
  }
  const owners = $('h2')
    .filter((_, el) => text($(el)) === 'Owner:')
    .next()
  if (owners.length === 1) {
    const name = clean(owners.html().split(/<br\b/i)[0].replace(/&amp;/g, '&'))
    if (
      /^[A-Z0-9 .,'&-]+\b(?:LLC|INC|CORP|LTD)\.?$/.test(name) &&
      !/\b(?:TRUSTEE|C\/O|ET AL)\b/.test(name)
    ) {
      await emit('company', { name, sunbiz_document_number: null })
      await link('company_has_property', 'company', 'property')
    } else {
      const person = name.match(/^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?$/)
      if (
        person &&
        !/\b(?:LLC|INC|TRUST|BANK|COMPANY|CORP|ET AL|ESTATE|HOLDINGS|ASSOCIATION|COUNTY|CITY|FLORIDA|PROPERTIES)\b/.test(
          name,
        ) &&
        !unknown.test(name)
      ) {
        const title = (s) => s[0] + s.slice(1).toLowerCase()
        await emit('person', {
          first_name: title(person[2]),
          last_name: title(person[1]),
          middle_name: person[3] || null,
          prefix_name: null,
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] || person[4] || null,
          birth_date: null,
          veteran_status: null,
          us_citizenship_status: null,
        })
        await link('person_has_property', 'person', 'property')
      }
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
