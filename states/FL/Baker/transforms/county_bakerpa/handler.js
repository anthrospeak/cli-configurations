import { load } from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(
        / (STREET|ROAD|LANE|CIRCLE|DRIVE|AVENUE|COURT|TRAIL|BOULEVARD)(?= |$)/g,
        (_, word) =>
          ' ' +
          {
            STREET: 'ST',
            ROAD: 'RD',
            LANE: 'LN',
            CIRCLE: 'CIR',
            DRIVE: 'DR',
            AVENUE: 'AVE',
            COURT: 'CT',
            TRAIL: 'TRL',
            BOULEVARD: 'BLVD',
          }[word],
      )
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|ADDRESS|NONAME|MISSING|TEST|UNDEFINED|NOT APPLICABLE|NO NUMBER|UNIDENTIFIED|TBA|NO CITY|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|CIR|TRL) \d/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    (postal !== null && !/^3[2-4]\d{3}$/.test(clean(postal))) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal) || null,
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
const pageURL = 'https://www.bakerpa.com/propertydetails.php'
const apiURL = 'https://www.bakerpa.com/data5.php'
function validId(id) {
  if (typeof id !== 'string' || !/^\d{3}[NS]\d{14}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function field($, key) {
  const node = $('[id="' + key + '"]')
  if (node.length !== 1) throw Error('Missing or duplicate ' + key)
  return clean(node.text())
}
function pageId($) {
  if (
    clean($('title').text()) !== 'Parcel Details' ||
    !/Baker County Property Appraiser/i.test($('body').text())
  )
    throw invalidSourceRecord;
  return validId(field($, 'main_parcel'))
}
function amount(value) {
  if (
    !/^\d+(?:\.\d{1,2})?$/.test(String(value)) ||
    !Number.isSafeInteger(Math.round(Number(value) * 100))
  )
    throw Error('Invalid amount')
  return Number(value)
}
function record($, r, id) {
  if (
    pageId($) !== id ||
    r.success !== true ||
    r.PIN !== id ||
    clean(r.dsp_strap).replaceAll('-', '') !== id
  )
    throw invalidSourceRecord;
  if (
    typeof r.str_num !== 'string' ||
    typeof r.city1 !== 'string' ||
    upper(field($, 'site_address')) !== upper(r.str_num + ' ' + r.city1 + ', FL')
  )
    throw Error('Conflicting Baker situs')
  const site = { ...address(r.str_num, '', r.city1, null), county_name: 'Baker' }
  const legal = clean(r.legal.join(' '))
  if (
    !legal ||
    legal !== field($, 'legal') ||
    field($, 'use_cd') !== clean(r.use_cd + ' - ' + r.dscr) ||
    field($, 'acres') !== clean(r.acres)
  )
    throw Error('Property descriptions differ')
  const unit = /^(?:LEG )?(?:UNIT|APT) #?([A-Z0-9-]+)\b/.exec(legal)
  if ((unit && unit[1] !== site.unit_identifier) || (/^04/.test(r.use_cd) && !site.unit_identifier))
    throw invalidSourceRecord;
  const years = [
    ...$('body')
      .text()
      .matchAll(/All values displayed are (20\d\d) Certified values\./gi),
  ]
  if (years.length !== 1) throw invalidSourceRecord;
  const year = Number(years[0][1])
  for (const key of [
    'land_cm',
    'land_ca',
    'xf',
    'bld',
    'mkt',
    'cap_co',
    'cap_sch',
    'ex_val_co',
    'ex_val_sch',
    'tax_val_co',
    'tax_val_sch',
    'diff',
  ]) {
    const val = key === 'diff' ? amount(r.diff_hx) + amount(r.diff_cap) : amount(r[key])
    if (amount(field($, key).replace(/^\$/, '').replaceAll(',', '')) !== val)
      throw invalidSourceRecord;
  }
  for (const k of ['co', 'sch'])
    if (amount(r['cap_' + k]) - amount(r['ex_val_' + k]) !== amount(r['tax_val_' + k]))
      throw invalidSourceRecord;
  function checkRows(rows, keys) {
    if (!Array.isArray(rows)) throw invalidSourceRecord;
    for (const [key, parallel] of Object.entries(keys)) {
      if (
        !Array.isArray(r[parallel]) ||
        rows.length !== r[parallel].length ||
        rows.some((row, i) => row[key] !== r[parallel][i])
      )
        throw invalidSourceRecord;
    }
  }
  checkRows(r.buildings, {
    number: 'bld_num',
    code: 'bld_cd',
    year_built: 'yr_act',
    year_effective: 'yr_eff',
    heated_area: 'heated',
    effective_area: 'adj_area',
    value: 'bld_val',
  })
  checkRows(r.exemptions, { code: 'ex_cd', description: 'ex_dsc', value: 'ex_val' })
  checkRows(r.sales, {
    date: 'sale_dos',
    instrument_type: 'sale_instr',
    qualification_code: 'sale_qu',
    vacant_improved: 'sale_vi_flag',
    book: 'sale_bk',
    page: 'sale_pg',
    price: 'sale_amt',
    combined_instrument: 'sale_comb',
  })
  const buildingTable = $('#bld_table tr').filter((_, el) => $(el).find('td').length > 0)
  if (buildingTable.length !== r.buildings.length) throw Error('Building count differs')
  for (const [i, b] of r.buildings.entries()) {
    const cells = buildingTable
      .eq(i)
      .find('td')
      .toArray()
      .map((el) => clean($(el).text()))
    if (
      cells.length !== 7 ||
      cells.slice(0, 6).join('|') !==
        [
          b.number,
          b.description,
          b.year_built,
          b.year_effective,
          b.heated_area,
          b.effective_area,
        ].join('|') ||
      amount(cells[6].replace(/^\$/, '').replaceAll(',', '')) !== amount(b.value)
    )
      throw invalidSourceRecord;
  }
  if (clean(r.exemptions.map((e) => e.description).join(', ')) !== field($, 'exemptions'))
    throw Error('Conflicting exemptions')
  if (
    $('[id="owner_name"]').length !== 1 ||
    clean(
      $('#owner_name')
        .contents()
        .toArray()
        .map((n) => $(n).text())
        .join(' '),
    ) !== clean(r.name.join(' ')) ||
    field($, 'mailing1') !== clean(r.mailing1) ||
    field($, 'csz') !== clean(r.city + ', ' + r.state + ' ' + r.zip)
  )
    throw invalidSourceRecord;
  const table = $('#sales_container tr').filter((_, el) => $(el).find('td').length > 0)
  if (table.length !== r.sales.length) throw invalidSourceRecord;
  const seen = new Set(),
    instruments = []
  for (const [i, s] of r.sales.entries()) {
    const row = table.eq(i),
      cells = row
        .find('td')
        .toArray()
        .map((el) => clean($(el).text()))
    if (
      cells.length !== 8 ||
      cells.slice(0, 7).join('|') !==
        [
          i + 1,
          s.date,
          s.instrument_type,
          s.qualification_code,
          s.vacant_improved,
          s.book,
          s.page,
        ].join('|') ||
      amount(cells[7].replace(/^\$/, '').replaceAll(',', '')) !== amount(s.price)
    )
      throw invalidSourceRecord;
    if (
      !/^(?:18|19|20)\d\d-\d\d-\d\d$/.test(s.date) ||
      /^(?:1899-12-30|1900-01-01|1970-01-01)$/.test(s.date) ||
      !Number.isFinite(Date.parse(s.date)) ||
      new Date(s.date).toISOString().slice(0, 10) !== s.date
    )
      throw invalidSourceRecord;
    const ref = clean(s.combined_instrument),
      key = s.book + '/' + s.page
    const target = /inst_num=([A-Z0-9]+)\\u0026/.exec(row.attr('onclick') || '')?.[1] || ''
    // The hyperlink sometimes pads a five-digit page differently from the detail field.
    // Keep the book and page only when both independently identify that same recording.
    if (target !== ref) {
      if (
        !/^\d{4}$/.test(s.book) ||
        !/^\d+$/.test(s.page) ||
        ![target, ref].every(
          (n) => /^\d+$/.test(n) && n.startsWith(s.book) && Number(n.slice(4)) === Number(s.page),
        )
      )
        throw Error('Recording reference mismatch')
    }
    instruments.push(target === ref && /^[A-Z]?\d+$/.test(ref) ? ref : undefined)
    if (/^[A-Z]?\d+$/.test(s.book) && /^\d+$/.test(s.page)) {
      if (seen.has(key) || (ref && ref !== s.book + s.page.padStart(8, '0')))
        throw Error('Duplicate or conflicting recording')
      seen.add(key)
    }
  }
  return { site, year, legal, instruments }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const { captures, sourceUrl, request_identifier } = input.captures
  const [p, d] = captures,
    a = p?.request,
    b = d?.request,
    id = validId(a?.multiValueQueryString?.parcel?.[0])
  if (
    captures.length !== 2 ||
    p.name !== 'page' ||
    p.path !== 'captures/page.html' ||
    p.type !== 'html' ||
    d.name !== 'detail' ||
    d.path !== 'captures/detail.json' ||
    d.type !== 'json' ||
    (request_identifier != null && request_identifier !== id) ||
    sourceUrl !== pageURL + '?parcel=' + id ||
    a.method !== 'GET' ||
    a.url !== pageURL ||
    Object.keys(a).sort().join() !== 'method,multiValueQueryString,url' ||
    JSON.stringify(a.multiValueQueryString) !== JSON.stringify({ parcel: [id] }) ||
    b.method !== 'POST' ||
    b.url !== apiURL ||
    Object.keys(b).sort().join() !== 'headers,json,method,url' ||
    JSON.stringify(b.json) !== JSON.stringify({ parcel: id }) ||
    JSON.stringify(b.headers) !== JSON.stringify({ 'content-type': 'application/json' })
  )
    throw invalidSourceRecord;
  const r = JSON.parse(await readCapture('detail'))
  const { site, year, legal, instruments } = record(load(await readCapture('page')), r, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const primary = 'source_http_request',
    page = 'source_http_request_page'
  for (const [key, capture] of [
    [primary, d],
    [page, p],
  ]) {
    await writeJson(key, capture.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[capture.name],
    )
  }
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, primary)
  }
  await emit('normalized_address', site)
  await link('normalized_address_has_source_http_request', 'normalized_address', page)
  const one = r.buildings.length === 1 ? r.buildings[0] : null
  function built(value) {
    if (!Number(value)) return
    if (!/^\d{4}$/.test(value) || Number(value) < 1700 || Number(value) > year)
      throw invalidSourceRecord;
    return Number(value)
  }
  const plat = /^LEG LOT ([A-Z0-9]+) (?:BLK ([A-Z0-9]+) )?([A-Z0-9 '&.-]+) PB \d/.exec(legal)
  const str = /\bSEC (\d{1,2})-(\d[NS])-(\d\d[EW])\b/.exec(legal)
  const use = r.use_cd.slice(0, 2),
    mobile = use === '02',
    ag = /^[56]\d$/.test(use)
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type:
      {
        '00': 'VacantLand',
        '01': 'SingleFamily',
        '02': 'MobileHome',
        '03': 'MultipleFamily',
        '04': 'Condominium',
        '05': 'Cooperative',
        '08': 'MultipleFamily',
      }[use] || 'LandParcel',
    property_usage_type: ag
      ? 'Agricultural'
      : /^0\d$/.test(use)
        ? 'Residential'
        : /^[1-3]/.test(use)
          ? 'Commercial'
          : use[0] === '4'
            ? 'Industrial'
            : undefined,
    subdivision: plat?.[3],
    property_structure_built_year: built(one?.year_built),
    property_effective_built_year: built(one?.year_effective),
    area_under_air: one && amount(one.heated_area) >= 10 ? String(one.heated_area) : undefined,
    structure_form: mobile ? 'MobileHome' : undefined,
    ownership_estate_type: r.name.includes('(LIFE ESTATE)')
      ? 'LifeEstate'
      : use === '04'
        ? 'Condominium'
        : use === '05'
          ? 'Cooperative'
          : undefined,
    build_status: r.buildings.length ? 'Improved' : use === '00' ? 'VacantLand' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  if (plat || str) {
    await emit('location', {
      section: str?.[1] || null,
      township: str?.[2] || null,
      range: str?.[3] || null,
      lot: plat?.[1] || null,
      block: plat?.[2] || null,
    })
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', {
    name: 'Baker parcel ' + id + ' certified values ' + year,
    original_url: sourceUrl,
  })
  await link('file_has_source_http_request', 'file', page)
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const owners = r.name,
    state = r.state,
    streetMail = r.mailing1,
    extraMail = clean(r.mailing2) || clean(r.mailing3),
    cityMail = r.city,
    zipMail = r.zip

  // Baker displays the surname first. Skip estate annotations and ambiguous organizations.
  function ownerEntity(text) {
    const owner = clean(text)
    if (
      !owner ||
      /\b(?:ET AL|CONFIDENTIAL|PROTECTED|REDACTED|EXEMPT|WITHHELD|UNKNOWN|UNAVAILABLE|TRUST|ESTATE|TRUSTEE|TR|TTEE|HEIRS|JTWROS|TENANTS|SURVIVORSHIP|LIFE|DECEASED)\b/i.test(
        owner,
      )
    )
      return
    if (/^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD|LP|ASSOCIATION|BANK|CORPORATION)\.?$/.test(owner))
      return ['company', { name: owner, sunbiz_document_number: null }]
    const m = /^([A-Z]{2,}),? ([A-Z]{2,})(?: ([A-Z]+?))?(?: (JR|SR|II|III|IV))?$/.exec(owner)
    if (
      !m ||
      owner.length >= 30 ||
      /\b(?:AND|OR|PUBLIC|BOARD|DISTRICT|AUTHORITY|SOCIETY|NATIONAL|UNITED|STATES|TRUSTEES|CO|COMPANY|SCHOOL|PARTNERSHIP|SECRETARY|COUNTY|STATE|CITY|BANK|CHURCH|HOLDINGS|UNIVERSITY|PROPERTIES|INVESTMENTS|PARTNERS|DEVELOPMENT|FOUNDATION|LLC|INC|CORP|LP|ET|AL|LTD|ASSN|USA|DEPT|DEPARTMENT|FAMILY|REALTY|ENTERPRISES|GROUP|HOMES|LAND|FLORIDA|REVOCABLE|SERVICES|FARMS|OF|THE|EITHER|AS|LIVING|TRUSTS|CREDIT|UNION|INCORPORATED)\b/.test(
        owner,
      )
    )
      return
    const title = (v) => (v ? v[0] + v.slice(1).toLowerCase() : null)
    const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
    return [
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: suffix[m[3]] ? null : title(m[3]),
        suffix_name: suffix[m[4]] || suffix[m[3]] || null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }
  let mail
  if (state === 'FL' && !extraMail) {
    try {
      mail = address(streetMail, '', cityMail, zipMail)
    } catch {
      /* An unsupported mailing address is never a site. */
    }
  }
  let mailed = false
  for (const [i, text] of owners.entries()) {
    const result = ownerEntity(text)
    if (!result) continue
    const [kind, party] = result,
      key = kind + '_' + (i + 1)
    await emit(kind, party, key)
    await link(kind + '_has_property', key, 'property')
    if (mail) {
      if (!mailed) await emit('normalized_address', mail, 'normalized_address_mail')
      mailed = true
      await link(kind + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  if (amount(r.acres) > 0) {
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
    lot.lot_size_acre = amount(r.acres)

    lot.lot_type =
      lot.lot_size_acre > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (r.buildings.length > 0) {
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
    structure.number_of_buildings = r.buildings.length
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  await emit('tax', {
    tax_year: year,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
    property_market_value_amount: amount(r.mkt),
    property_building_amount: amount(r.bld),
    property_land_amount: amount(r.land_cm),
    property_assessed_value_amount: amount(r.cap_co),
    property_taxable_value_amount: amount(r.tax_val_co),
    county_taxable_value_amount: amount(r.tax_val_co),
    school_taxable_value_amount: amount(r.tax_val_sch),
    property_exemption_amount: amount(r.ex_val_co),
    agricultural_valuation_amount: amount(r.land_ca) || undefined,
    homestead_cap_loss_amount: amount(r.diff_hx) || undefined,
  })
  await link('tax_has_source_http_request', 'tax', page)
  await link('property_has_tax', 'property', 'tax')
  await emit('tax_jurisdiction', { jurisdiction_name: 'Baker County', jurisdiction_type: 'County' })
  await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  for (const [i, x] of r.exemptions.entries()) {
    const ref = 'tax_exemption_' + (i + 1)
    const kind = {
      HOMESTEAD: 'Homestead',
      'ADDITIONAL 25000 HX': 'Add. Homestead',
      'COUNTY SENIOR': 'Senior',
      WIDOW: 'Wid/Vet/Dis',
      WIDOWER: 'Wid/Vet/Dis',
      'NON VET DISABILITY': 'Wid/Vet/Dis',
    }[upper(x.description)]
    await emit(
      'tax_exemption',
      { tax_year: year, exemption_value: amount(x.value), exemption_type: kind || null },
      ref,
    )
    await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', ref)
  }
  for (const [i, sale] of r.sales.entries()) {
    const name = 'sales_history_' + (i + 1)
    const multi =
      /\b(?:MULTI(?:PLE)?[ -]?(?:PARCELS?|LOT|FOLIO)|BULK SALE|PACKAGE SALE)\b/i.test(legal) ||
      /\b(?:MULTI(?:PLE)?[ -]?(?:PAR(?:CEL)?S?|LOT|FOLIO)|BULK|PACKAGE|COMBINED SALE|MULTIPLE PROPERTIES)\b/i.test(
        Object.values(sale).join(' '),
      ) ||
      Object.entries(sale).some(
        ([k, v]) =>
          /multi|m_par|aggregate|bulk|package/i.test(k) && !/^(?:0|false|no|n|)$/i.test(clean(v)),
      ) ||
      Number(sale.parcel_count) > 1 ||
      (Array.isArray(sale.parcels) && sale.parcels.length > 1)
    const value = amount(sale.price)
    await emit(
      'sales_history',
      {
        ownership_transfer_date: sale.date,
        purchase_price_amount: !multi && value ? value : undefined,
      },
      name,
    )
    const recorded = /^[A-Z]?\d+$/.test(sale.book) && /^\d+$/.test(sale.page)
    const instrument = recorded ? instruments[i] : undefined
    const file = 'file_sale_' + (i + 1)
    const ref = recorded
      ? ' OR ' + sale.book + '/' + sale.page + (instrument ? ' instrument ' + instrument : '')
      : ''
    await emit(
      'file',
      {
        name:
          'Baker ' +
          id +
          ' transaction ' +
          (i + 1) +
          ' ' +
          sale.date +
          ' ' +
          sale.instrument_type +
          ref +
          ' ' +
          sale.qualification_code +
          ' ' +
          sale.vacant_improved,
        original_url: sourceUrl,
      },
      file,
    )
    await link('property_has_file', 'property', file)
    await link('property_has_sales_history', 'property', name)
    if (recorded) {
      const deed = 'deed_' + (i + 1)
      await emit(
        'deed',
        {
          book: sale.book,
          page: sale.page,
          instrument_number: instrument,
          deed_type: { WD: 'Warranty Deed', QC: 'Quitclaim Deed' }[sale.instrument_type],
        },
        deed,
      )
      await link('sales_history_has_deed', name, deed)
      await link('deed_has_file', deed, file)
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
