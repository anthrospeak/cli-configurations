import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(street, zip, city) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street).toUpperCase(),
    )
  const z = /^(98\d{3})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !z ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(UNKNOWN|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|UNNAMED|UNDETERMINED|REDACTED|WITHHELD|UNNUMBERED|NO NAME|INVALID|NOT AVAILABLE|TBD|PENDING|NONE|NULL|N A|NA|UNK|XXX+|VACANT|APT|STE|SUITE|UNIT|PO BOX|P O BOX)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: 'WA',
    county_name: 'King',
    country_code: 'US',
    postal_code: z[1],
    plus_four_postal_code: z[2] || null,
    route_number: null,
  }
}
const base = 'https://blue.kingcounty.com/Assessor/eRealProperty/'
function one($, id) {
  const item = $('[id="cphContent_' + id + '"]')
  if (item.length !== 1) throw Error('Missing or repeated ' + id)
  return item
}
function fields($, name) {
  const out = Object.create(null)
  one($, 'DetailsView' + name)
    .find('tr')
    .each((_, tr) => {
      const cells = $(tr).children('td')
      const label = clean(cells.first().text())
      if (cells.length !== 2 || !label || label in out)
        throw Error('Unexpected or duplicate ' + name + ' field ' + label)
      out[label] = clean(cells.last().text())
    })
  return out
}
function checkPage($, page, id) {
  const dashboard = page === 'Dashboard'
  if (
    !/^\d{10}$/.test(id) ||
    /^0+$/.test(id) ||
    $('form#frmMain').length !== 1 ||
    $('form#frmMain').attr('action') !== './' + page + '.aspx?ParcelNbr=' + id
  )
    throw invalidSourceRecord;
  const header = fields($, dashboard ? 'DashboardHeader' : 'Parcel')
  const parcel = header[dashboard ? 'Parcel Number' : 'Parcel']
  if (
    parcel !== id.slice(0, 6) + '-' + id.slice(6) ||
    (!dashboard && one($, 'HiddenFieldParcel').attr('value') !== id)
  )
    throw invalidSourceRecord;
  const raw = header['Site Address']
  const parts = /^(.+) (98\d{3}(?:-\d{4})?)$/.exec(raw)
  if (!parts) throw Error('Missing or ambiguous property site')
  // Jurisdiction is a taxing jurisdiction. No situs city appears in this report.
  const situs = address(parts[1], parts[2], null)
  return { raw, situs, parcel_identifier: parcel.replace('-', '') }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const pages = ['Detail', 'Dashboard'],
    captures = input.captures.captures
  if (captures.length !== pages.length)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  const docs = {}
  let record
  for (const page of pages) {
    const name = page.toLowerCase(),
      req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + page + '.aspx' ||
      Object.keys(q || {}).join() !== 'ParcelNbr' ||
      !Array.isArray(q.ParcelNbr) ||
      q.ParcelNbr.length !== 1 ||
      typeof q.ParcelNbr[0] !== 'string'
    )
      throw Error('Unexpected assessor source')
    docs[name] = cheerio.load(await readCapture(name))
    const r = checkPage(docs[name], page, q.ParcelNbr[0])
    if (
      record &&
      (record.raw !== r.raw || record.parcel_identifier !== r.parcel_identifier)
    )
      throw invalidSourceRecord;
    record = r
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    if (input.capture_documents?.[name])
      await link(
        'source_http_request_has_source_document',
        key,
        input.capture_documents[name],
      )
  }
  const $ = docs.detail
  async function emit(type, data, key = type, sources = ['detail']) {
    await writeJson(key, data)
    for (const src of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + src,
      )
    return key
  }
  async function attach(type, data, key = type, sources) {
    await emit(type, data, key, sources)
    await link('property_has_' + type, 'property', key)
  }
  const { situs, parcel_identifier } = record
  const meta = fields($, 'Parcel2'),
    land = fields($, 'Land'),
    system = fields($, 'LandSystem')
  if (
    meta['Property Type'] !== 'R' ||
    !/^Single Family\b/i.test(land['Present Use']) ||
    /(?:Page\$|Select\$)/.test($('#cphContent_DetailsViewResBldg').html() || '')
  )
    throw Error('Expected a single residential building report')
  const b = fields($, 'ResBldg')
  const units = num(b['Living Units']),
    year = num(b['Year Built'])
  if (
    units !== 1 ||
    num(b['Building Number']) !== 1 ||
    year < 1700 ||
    year > 2100
  )
    throw invalidSourceRecord;
  const legalBase = 'FormViewLegalDescription_LabelLegalDescription'
  const legal = clean(one($, legalBase).text())
  const lot = clean(one($, legalBase + 'Lot').text()) || null,
    block = clean(one($, legalBase + 'Block').text()) || null
  if (
    (meta['Plat Lot / Unit Number'] || null) !== lot ||
    (meta['Plat Block / Building Number'] || null) !== block
  )
    throw invalidSourceRecord;
  const plss = /^(?:NW|NE|SE|SW)-(\d+)-(\d+)-(\d+)$/.exec(
    meta['Quarter-Section-Township-Range']?.replace(/\s/g, ''),
  )
  if (!plss) throw Error('Unrecognized survey location')
  const sources = Object.keys(docs)
  await emit('normalized_address', situs, 'normalized_address', sources)
  await emit('property', {
    parcel_identifier,
    property_legal_description_text: legal || null,
    property_type: 'Building',
    property_usage_type: 'Residential',
    build_status: 'Improved',
    number_of_units: units,
    property_structure_built_year: year,
    zoning: system.Zoning || null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await attach('location', {
    block,
    lot,
    section: plss[1],
    township: plss[2],
    range: plss[3],
  })
  for (const page of pages) {
    const tag = page.toLowerCase()
    await attach(
      'file',
      {
        name: 'King County eReal Property ' + page,
        original_url: base + page + '.aspx?ParcelNbr=' + parcel_identifier,
      },
      'file_' + tag,
      [tag],
    )
  }
  function num(s) {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
      throw Error('Invalid assessor number ' + s)
    const n = Number(s.replace(/[$,]/g, ''))
    if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER)
      throw Error('Out of range amount')
    return n
  }
  function grid(doc, id, columns, optional = false) {
    if (optional && !doc('#cphContent_GridView' + id).length) return []
    const trs = one(doc, 'GridView' + id)
      .find('tr')
      .toArray()
    const cells = (tr) =>
      doc(tr)
        .children('th,td')
        .toArray()
        .map((td) => clean(doc(td).text()))
    if (!trs.length || cells(trs.shift()).join('|') !== columns)
      throw Error('Unexpected ' + id + ' columns')
    const rows = trs.map(cells)
    if (rows.some((r) => r.length !== columns.split('|').length))
      throw invalidSourceRecord;
    return rows
  }
  const rolls = grid(
    $,
    'TaxRoll',
    'Account|Valued Year|Tax Year|Omit Year|Levy Code|Appraised Land Value ($)|Appraised Imps Value ($)|Appraised Total Value ($)|New Dollars ($)|Taxable Land Value ($)|Taxable Imps Value ($)|Taxable Total Value ($)|Tax Value Reason',
  )
  const dash = docs.dashboard
  const summary = grid(
    dash,
    'DBTaxRoll',
    'Valued Year|Tax Year|Appraised Land Value ($)|Appraised Imps Value ($)|Appraised Total ($)|Appraised Imps Increase ($)|Taxable Land Value ($)|Taxable Imps Value ($)|Taxable Total ($)',
  )
  const levy = (k) => clean(one(dash, 'FormViewLevyDist_Label' + k).text())
  const current = levy('2'),
    code = levy('1'),
    rate = num(levy('RegularRate'))
  if (
    !rolls.length ||
    summary.length !== rolls.length ||
    code !== meta['Levy Code'] ||
    !rolls.some((r) => r[2] === current && r[4] === code)
  )
    throw Error('Missing or conflicting roll and levy')
  const seen = new Set()
  for (const row of rolls) {
    const [account, valued, year, omit, levyCode] = row
    if (
      !/^\d{12}$/.test(account) ||
      !account.startsWith(parcel_identifier) ||
      !/^\d{4}$/.test(year) ||
      !/^\d{4}$/.test(valued) ||
      omit ||
      seen.has(year)
    )
      throw invalidSourceRecord;
    seen.add(year)
    const other = summary.filter((r) => r[1] === year)
    if (
      other.length !== 1 ||
      other[0].join('|') !== row.slice(1, 3).concat(row.slice(5, 12)).join('|')
    )
      throw invalidSourceRecord;
    const [land, building, appraised, , taxLand, taxBuilding, taxable] = row
      .slice(5, 12)
      .map(num)
    if (land + building !== appraised || taxLand + taxBuilding !== taxable)
      throw Error('Inconsistent assessment totals')
    // Earlier rolls can show zeros across all appraisal columns but real taxable values.
    const assessment =
      appraised === 0 && taxable > 0
        ? { property_building_amount: null }
        : {
            property_land_amount: land,
            property_building_amount: building,
            property_assessed_value_amount: appraised,
          }
    await attach(
      'tax',
      {
        tax_year: Number(year),
        ...assessment,
        property_taxable_value_amount: taxable,
        ...(year === current && levyCode === code
          ? { millage_rate: rate }
          : {}),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'tax_' + year,
      ['detail', 'dashboard'],
    )
  }
  function date(s) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
    if (!m || m[3] < '1800' || /^0?1\/0?1\/1900$/.test(s))
      throw Error('Invalid document date')
    const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
    return iso
  }
  const sales = grid(
    $,
    'Sales',
    'Excise Number|Recording Number|Document Date|Sale Price|Seller Name|Buyer Name|Instrument|Sale Reason',
    true,
  )

  const recorded = new Set()
  for (const [i, row] of sales.entries()) {
    const [excise, recording, day, price, seller, buyer, instrument, reason] =
      row
    const number = /^0+$/.test(recording) ? '' : recording
    if (number && (!/^\d{8,18}$/.test(number) || recorded.has(number)))
      throw Error('Conflicting recording number')
    if (number) recorded.add(number)
    for (const [field, id] of [
      ['ByRecordingNumber', recording],
      ['Sale', excise],
    ]) {
      const anchor = $('#cphContent_GridViewSales_HyperLink' + field + '_' + i)
      if (
        anchor.length > 1 ||
        (anchor.length &&
          ((anchor.attr('href') &&
            !anchor.attr('href').endsWith('cfn=' + id)) ||
            clean(anchor.text()) !== id))
      )
        throw invalidSourceRecord;
    }
    const sale = { ownership_transfer_date: date(day) }
    if (
      price &&
      !/multi[ -]?(?:parcel|property|account)|multiple (?:lots|properties|parcels|accounts)|assemblage|bulk sale/i.test(
        row.join(' '),
      )
    )
      sale.purchase_price_amount = num(price)
    const key = 'sales_history_' + (i + 1)
    await attach('sales_history', sale, key)
    const deed_type = {
      'quit claim deed': 'Quitclaim Deed',
      'quitclaim deed': 'Quitclaim Deed',
      'statutory warranty deed': 'Warranty Deed',
      'warranty deed': 'Warranty Deed',
      'bargain and sale deed': 'Bargain and Sale Deed',
      'special warranty deed': 'Special Warranty Deed',
      'trustee’s deed': "Trustee's Deed",
      "trustee's deed": "Trustee's Deed",
    }[instrument.toLowerCase()]
    if (deed_type || (number && /\bdeed\b/i.test(instrument))) {
      const deed = await emit(
        'deed',
        {
          ...(number ? { instrument_number: number } : {}),
          ...(deed_type ? { deed_type } : {}),
        },
        'deed_' + (i + 1),
      )
      await link('sales_history_has_deed', key, deed)
    }
    if (
      /^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD)\.?$/i.test(buyer) &&
      !/(?:TRUST|ET AL| AND |\bLLC\b .+)/i.test(buyer)
    ) {
      const company = await emit(
        'company',
        { name: buyer, sunbiz_document_number: null },
        'company_' + (i + 1),
      )
      await link('sales_history_has_company', key, company)
    }
  }
  await attach('parcel', { parcel_identifier })
  const empty = (fields) =>
    Object.fromEntries(fields.split(' ').map((k) => [k, null]))
  const sqft = num(land['Land SqFt']),
    acres = num(land.Acres)
  if (sqft <= 0 || Math.abs(sqft / 43560 - acres) > 0.0051)
    throw Error('Conflicting lot measurements')
  const views = fields($, 'LandViews')
  const mountains = ['Rainier', 'Olympics', 'Cascades'].some((k) =>
    /^(POOR|FAIR|AVERAGE|GOOD|EXCELLENT)$/.test(views[k]),
  )
  await attach('lot', {
    ...empty(
      'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
    ),
    lot_area_sqft: sqft,
    lot_size_acre: acres,
    lot_type:
      sqft > 10890
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre',
    view: mountains
      ? 'MountainView'
      : views['Seattle Skyline']
        ? 'CitySkylineView'
        : null,
  })
  const size = (k) => num(b[k])
  const baseArea = size('1st Floor'),
    upper = size('1/2 Floor') + size('2nd Floor') + size('Upper Floor')
  const basement = size('Total Basement'),
    finished = size('Finished Basement'),
    garage = size('Basement Garage')
  const above = size('AGLA'),
    total = size('Total Finished Area')
  if (
    baseArea + upper !== above ||
    total !== above + finished ||
    basement < finished + garage
  )
    throw Error('Conflicting finished areas')
  await attach('structure', {
    ...empty(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),
    number_of_stories: size('Stories'),
    finished_base_area: baseArea,
    finished_upper_story_area: upper,
    finished_basement_area: finished,
    unfinished_upper_story_area:
      size('Unfinished 1/2') + size('Unfinished Full'),
    ...(garage === 0 ? { unfinished_basement_area: basement - finished } : {}),
  })
  const heat = b['Heat Source'],
    systemType = b['Heat System']
  const utility = {
    ...empty(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    ),
    water_source_type:
      { 'WATER DISTRICT': 'Public', PUBLIC: 'Public', WELL: 'Well' }[
        system.Water
      ] || null,
    sewer_type:
      { PUBLIC: 'Public', SEPTIC: 'Septic' }[system['Sewer/Septic']] || null,
    heating_system_type:
      { 'Heat Pump': 'HeatPump', Baseboard: 'Baseboard', Radiant: 'Radiant' }[
        systemType
      ] ||
      { Gas: 'Gas', Electricity: 'Electric', Electric: 'Electric' }[heat] ||
      null,
    heating_fuel_type:
      {
        Oil: 'Oil',
        Electricity: 'Electric',
        Electric: 'Electric',
        Propane: 'Propane',
        'Natural Gas': 'NaturalGas',
      }[heat] || null,
  }
  await attach('utility', utility)
  const indices = new Map()
  async function space(
    space_type,
    is_finished,
    size_square_feet,
    parent,
    extra = {},
  ) {
    const n = (indices.get(space_type) || 0) + 1
    indices.set(space_type, n)
    const key =
      'layout_' + space_type.toLowerCase().replace(/[^A-Za-z]+/g, '_') + '_' + n
    const data = {
      ...empty(
        'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
      ),
      space_type,
      space_type_index: String(n),
      is_exterior: false,
      is_finished,
      size_square_feet,
      building_number: size('Building Number'),
      ...extra,
    }
    await attach('layout', data, key)
    if (parent) await link('layout_has_layout', parent, key)
    await link('layout_has_structure', key, 'structure')
    return key
  }
  if (total > 0) {
    const living = await space('Living Area', true, total, null, {
      built_year: year,
      livable_area_sq_ft: total,
    })
    for (const [label, type] of Object.entries({
      Bedrooms: 'Bedroom',
      'Full Baths': 'Full Bathroom',
      '3/4 Baths': 'Three-Quarter Bathroom',
      '1/2 Baths': 'Half Bathroom / Powder Room',
    })) {
      const count = size(label)
      if (!Number.isInteger(count) || count > 50)
        throw Error('Invalid room count')
      for (let j = 0; j < count; j++) await space(type, true, null, living)
    }
    if (finished) await space('Basement', true, finished, living)
    if (!garage && basement > finished)
      await space('Basement', false, basement - finished, null)
  }
  // These are permit rows on the parcel report itself. Review dates are not finals.
  const permits = grid(
    $,
    'Permits',
    'Permit Number|Permit Description|Type|Issue Date|Permit Value|Issuing Jurisdiction|Reviewed Date',
    true,
  )
  for (const [
    i,
    [permit_number, description, type, issued],
  ] of permits.entries()) {
    if (!permit_number || /^(?:0+|NONE|N\/A|UNKNOWN)$/i.test(permit_number))
      throw Error('Invalid permit number')
    const electrical = /^(?:ELE[-\d])|\-EL$/.test(permit_number)
    const improvement_type = electrical
      ? 'Electrical'
      : /retaining wall/i.test(description)
        ? 'SiteDevelopment'
        : /\-CN$/.test(permit_number) || type === 'Remodel'
          ? 'ResidentialConstruction'
          : null
    const improvement_action = /^PANEL REPLACEMENT/i.test(description)
      ? 'Replacement'
      : /\bNew\b/.test(type)
        ? 'New'
        : (type === 'Remodel' &&
              !/\b(?:addition|replace)\b/i.test(description)) ||
            (/\b(?:alterations|retrofit)\b/i.test(description) &&
              !/\baddition\b/i.test(description))
          ? 'Alteration'
          : null
    await attach(
      'property_improvement',
      {
        permit_number,
        permit_issue_date: issued ? date(issued) : null,
        improvement_status: issued ? 'Permitted' : null,
        improvement_type,
        improvement_action,
        contractor_type: null,
        completion_date: null,
      },
      'property_improvement_' + (i + 1),
    )
  }
  // Jurisdiction accompanies the parcel's current levy code, not the street address.
  const jurisdiction = meta.Jurisdiction
  if (
    jurisdiction &&
    !/^(UNKNOWN|NONE|UNINCORPORATED|N\/A)$/i.test(jurisdiction)
  ) {
    await emit('tax_jurisdiction', { jurisdiction_name: jurisdiction })
    await link('tax_has_tax_jurisdiction', 'tax_' + current, 'tax_jurisdiction')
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
