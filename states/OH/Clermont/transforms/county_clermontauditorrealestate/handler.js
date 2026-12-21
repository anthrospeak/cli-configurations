import { load } from 'cheerio'
const modes = [
  'profileall_clermont',
  'residential',
  'oby_clermont',
  'value_history',
  'valuesall_current',
  'taxsum_clermont',
  'tax_summary_prior',
  'sales_clermont',
]
const url =
  'https://www.clermontauditorrealestate.org/_web/datalets/datalet.aspx'
const pinPattern = /^\d{6}\.\d{3}\.$/
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function table($, label, optional = false) {
  const t = $('table[id]').filter((_, e) => tidy($(e).attr('id')) === label)
  if (!t.length && optional) return []
  if (t.length !== 1) throw Error('Expected one table: ' + label)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((c) => tidy($(c).text())),
    )
    .filter((row) => row.some(Boolean))
}
function pairs($, label) {
  const fields = table($, label).filter((row) => row[0])
  if (
    fields.some((r) => r.length !== 2) ||
    new Set(fields.map((r) => r[0])).size !== fields.length
  )
    throw Error('Ambiguous fields: ' + label)
  return Object.fromEntries(fields)
}
function identify($, mode, card, id, profile) {
  function field(key) {
    const f = $('#' + key)
    if (f.length !== 1) throw Error('Missing ' + key)
    return f.val()
  }
  const year = field('hdTaxYear')
  const header = tidy($('h1 td.DataletHeaderTop').text())
  const street = tidy($('h1 td.DataletHeaderBottom[align="right"]').text())
  if (
    !pinPattern.test(id) ||
    field('hdPin') !== id ||
    field('hdXPin') !== id ||
    header !== 'PARID: ' + id ||
    field('hdJur') !== '000' ||
    field('hdMode') !== mode.toUpperCase() ||
    field('hdCard') !== String(card) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Clermont County') ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE)\b|[&,/]/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  if (profile && (profile.street !== street || profile.year !== year))
    throw invalidSourceRecord;
  if (mode === 'profileall_clermont') {
    const site = pairs($, 'Parcel')
    if (
      site.Address !== street ||
      !Object.hasOwn(site, 'Unit #') ||
      site['Taxing District'] !== id.slice(0, 2) ||
      site['Tax Roll'] !== 'RP_OH'
    )
      throw invalidSourceRecord;
  }
  return { street, year, id }
}
function nextCard($, mode, card, { year, id }) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href')
  const prefix =
    '../Datalets/Datalet.aspx?mode=' +
    mode +
    '&UseSearch=no&pin=' +
    id +
    '&jur=000&taxyr=' +
    year +
    '&card=' +
    (card + 1) +
    '&item=0&State='
  if (
    mode !== 'sales_clermont' ||
    next.length !== 1 ||
    card >= 60 ||
    !href.startsWith(prefix)
  )
    throw Error('Unexpected additional card or navigation conflict: ' + mode)
  const state = /^([\d|]+)&items=1$/.exec(href.slice(prefix.length))?.[1]
  if (!state) throw Error('Unexpected sales navigation')
  return {
    jur: ['000'],
    taxyr: [year],
    card: [String(card + 1)],
    item: ['0'],
    State: [state],
    items: ['1'],
  }
}
const query = (mode, id, extra) => ({
  mode: [mode],
  UseSearch: ['no'],
  pin: [id],
  ...extra,
})
const keyFor = (mode, card) =>
  mode.replaceAll('_', '-') + (card > 1 ? '-' + card : '')
function address(line, unit = '') {
  const parsed =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT |UNIT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|UNDEFINED|NOT AVAILABLE|NO SITUS|NO STREET|UNDEVELOPED|UNADDRESSED)\b/.test(
      line + ' ' + unit,
    )
  )
    throw invalidSourceRecord;
  const words = parsed[2].split(' ')
  const dir = (w) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(w)
  const post = dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  if (
    !/^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  )
    throw invalidSourceRecord;
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(dir) ||
    !/[A-Z]/.test(words.join('')) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR|\d+)\b/.test(words.join(' '))
  )
    throw invalidSourceRecord;
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^0+$/.test(unit) ||
      (parsed[3] && unit !== parsed[3]))
  )
    throw invalidSourceRecord;
  const supplied = unit || parsed[3] || null
  if (
    supplied &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(supplied) || /^0+$/.test(supplied))
  )
    throw Error('Unit invalid')
  return {
    street_number: parsed[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: supplied,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Clermont',
    state_code: 'OH',
    country_code: 'US',
  }
}
// Auditor names are surname first. Skip fiduciary, ambiguous and compound forms.
function parties(label) {
  if (
    !label ||
    /\b(?:UNKNOWN|ET AL|ETAL|TRUST|TRUSTEE|TR|ESTATE|LIFE)\b/.test(label)
  )
    return []
  if (/^[A-Z0-9 .'-]+ (?:LLC|CORP|INC|LTD|COMPANY|LLP)\.?$/.test(label))
    return [['company', { name: label, sunbiz_document_number: null }]]
  if (
    /\b(?:JR|SR|II|III|IV|INC|LLC|CO|COMPANY|LTD|BANK|ASSOCIATION|CORP|CITY|VILLAGE|CHURCH|COUNTY|HOMES|PROPERTIES|SCHOOL|FAMILY|STATE|ENTERPRISES|INVESTMENTS|REALTY|LAND|GROUP|BUILDERS|CONSTRUCTION|TOWNSHIP|BOARD)\b/.test(
      label,
    )
  )
    return []
  const m =
    /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: & ([A-Z]{2,})(?: ([A-Z]+))?)?$/.exec(
      label,
    )
  if (!m) return []
  const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
  return (m[4] ? [2, 4] : [2]).map((i) => [
    'person',
    {
      first_name: title(m[i]),
      last_name: title(m[1]),
      middle_name: title(m[i + 1]),
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ])
}
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
    throw Error('Invalid amount ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (k) => 'source_http_request_' + k.replaceAll('-', '_')
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, source(key))
  }
  const pages = {},
    requests = {},
    captures = input.captures.captures
  const primary = 'profileall-clermont'
  let profile
  for (const mode of modes) {
    let extra = {}
    for (let card = 1; extra; card++) {
      const key = keyFor(mode, card)
      const matches = captures.filter((c) => c.name === key)
      if (matches.length !== 1) throw Error('Missing or duplicate page: ' + key)
      const request = matches[0].request
      const q = request.multiValueQueryString
      const $ = load(await readCapture(key))
      const page = identify(
        $,
        mode,
        card,
        profile?.id ?? $('#hdPin').val(),
        profile,
      )
      if (
        $('#hdXJur').val() !== '000' ||
        ($('#hdXTaxYr').val() && $('#hdXTaxYr').val() !== page.year)
      )
        throw invalidSourceRecord;
      profile ??= page
      const expected = query(mode, page.id, extra)
      if (
        request.url !== url ||
        request.method !== 'GET' ||
        Object.keys(q).length !== Object.keys(expected).length ||
        Object.entries(expected).some(
          ([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v),
        )
      )
        throw Error('Wrong parcel request')
      requests[key] = request
      pages[key] = $
      extra = nextCard($, mode, card, page)
    }
  }
  if (Object.keys(pages).length !== captures.length)
    throw invalidSourceRecord;
  for (const [key, request] of Object.entries(requests)) {
    await writeJson(source(key), request)
    await link(
      'source_http_request_has_source_document',
      source(key),
      input.capture_documents[key],
    )
  }
  async function fileFor(key) {
    const name = 'file_' + key.replaceAll('-', '_')
    // Keep the terminal PIN dot inside the query, away from URL punctuation trimming.
    const query = Object.entries(requests[key].multiValueQueryString)
      .reverse()
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
      .join('&')
    await emit(
      'file',
      name,
      {
        name: 'Clermont County Auditor ' + profile.id + ' ' + key,
        original_url: url + '?' + query,
      },
      key,
    )
    await link('property_has_file', 'property', name)
    return name
  }
  const { street, id, year } = profile
  const site = pairs(pages[primary], 'Parcel')
  const desc = pairs(pages[primary], 'Legal')
  const legal = ['Legal Desc 1', 'Legal Desc 2', 'Legal Desc 3']
    .map((k) => desc[k])
    .filter(Boolean)
    .join(' ')
  const use = site['Land Use Code']
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: /SINGLE FAMILY DWELLING/.test(use)
      ? 'SingleFamily'
      : /VACANT/.test(use)
        ? 'VacantLand'
        : 'LandParcel',
    property_usage_type:
      site.Class === 'RESIDENTIAL' ? 'Residential' : undefined,
  }
  async function emitProperty(...extra) {
    await emit('property', 'property', property, primary, ...extra)
    await emit(
      'normalized_address',
      'normalized_address',
      address(street, site['Unit #']),
      primary,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const lotId = /\bLOT ([A-Z0-9-]+)\b/.exec(legal)
    const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)
    const single =
      !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal) &&
      (legal.match(/\bLOT\b/g) || []).length === 1
    await emit(
      'location',
      'location',
      {
        township: null,
        range: null,
        section: null,
        lot: single ? lotId?.[1] || null : null,
        block: single ? block?.[1] || null : null,
      },
      primary,
    )
    await link('property_has_location', 'property', 'location')
    await fileFor(primary)
  }
  const blankLayout = {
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
  const blankUtility = {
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
  const blankStructure = {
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
  const blankLot = {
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
  const residential = pages.residential
  const b = table(residential, 'Residential', true).length
    ? pairs(residential, 'Residential')
    : null
  if (!b && !residential('body').text().includes('-- No Data --'))
    throw Error('Residential page incomplete')
  if (b) {
    if (
      property.property_type === 'VacantLand' ||
      !/^\d{4}$/.test(b['Year Built']) ||
      Number(b['Year Built']) < 1700 ||
      b['Year Built'] > year
    )
      throw invalidSourceRecord;
    property.property_structure_built_year = Number(b['Year Built'])
    if (b['PCT Complete'] === '100') property.build_status = 'Improved'
    else if (
      amount(b['PCT Complete'] || '0') > 0 &&
      Number(b['PCT Complete']) < 100
    )
      property.build_status = 'UnderConstruction'
  } else if (property.property_type === 'VacantLand')
    property.build_status = 'VacantLand'
  await emitProperty(...(b ? ['residential'] : []))
  await fileFor('residential')
  await fileFor('oby-clermont')
  await emit('parcel', 'parcel', { parcel_identifier: id }, primary)
  await link('property_has_parcel', 'property', 'parcel')
  const ownerFields = pairs(pages[primary], 'Owner')
  const owners = [ownerFields['Owner 1'], ownerFields['Owner 2']]
  if (
    tidy(pages[primary]('h1 td.DataletHeaderBottom[align="left"]').text()) !==
    owners[0]
  )
    throw Error('Owner header conflict')
  const mail = pairs(pages[primary], 'Tax Mailing Name and Address')
  const recipient = mail['Mailing Name 2'] ? '' : mail['Mailing Name 1']
  const mailLine = tidy([mail['Address 1'], mail['Address 2']].join(' ')),
    mailPlace = mail['Address 3']
  const yard = table(
    pages['oby-clermont'],
    'Other Building and Yard Improvements',
    true,
  )
  if (
    yard.length
      ? yard.shift().join('|') !==
        'Code|Description|Year Built|Effective Year|Condition|Width|Length|Area|Units|Make|Model'
      : !pages['oby-clermont']('body').text().includes('-- No Data --')
  )
    throw invalidSourceRecord;
  if (yard.some((row) => row.length !== 11))
    throw invalidSourceRecord;
  const acres = Number(site['Total Acres'])
  if (!Number.isFinite(acres) || acres < 0) throw Error('Invalid acreage')
  const lot = { ...blankLot, lot_size_acre: acres || null }
  const paving = yard.filter((row) => row[1] === 'CONC PAVE')
  if (paving.length === 1 && paving[0][8] === '1') {
    lot.paving_type = 'Concrete'
    lot.paving_area_sqft = amount(paving[0][7])
  }
  if (acres || lot.paving_type) {
    await emit(
      'lot',
      'lot',
      lot,
      primary,
      ...(lot.paving_type ? ['oby-clermont'] : []),
    )
    await link('property_has_lot', 'property', 'lot')
  }
  let spaceIndex = 0
  if (b) {
    const foundation = {
      FULL: 'Full Basement',
      PARTIAL: 'Partial Basement',
      CRAWL: 'Crawl Space',
    }[b.Basement]
    const style = /^COLONIAL\b/.test(b.Style)
      ? 'Colonial'
      : /^RANCH\b/.test(b.Style)
        ? 'Ranch'
        : null
    const structure = {
      ...blankStructure,
      foundation_type: foundation || null,
      architectural_style_type: style,
      number_of_stories: amount(b.Stories),
    }
    if (b['Finished Basement'])
      structure.finished_basement_area = amount(b['Finished Basement'])
    await emit('structure', 'structure', structure, 'residential')
    await link('property_has_structure', 'property', 'structure')
    const completion = b['PCT Complete']
    if (
      completion &&
      (!/^\d{1,3}$/.test(completion) || Number(completion) > 100)
    )
      throw Error('Invalid completion percentage')
    // The layout schema requires a known finish state. Blank completion is not zero.
    if (completion) {
      await emit(
        'layout',
        'layout',
        {
          ...blankLayout,
          is_finished: Number(completion) === 100,
          is_exterior: false,
          space_type: 'Building',
          space_type_index: '1',
          built_year: property.property_structure_built_year,
          size_square_feet: amount(b['Square Feet']),
        },
        'residential',
      )
      await link('property_has_layout', 'property', 'layout')
      await link('layout_has_structure', 'layout', 'structure')
    }
    if (b['Heat System'] === 'CENTRAL A/C') {
      await emit(
        'utility',
        'utility',
        { ...blankUtility, cooling_system_type: 'CentralAir' },
        'residential',
      )
      await link('property_has_utility', 'property', 'utility')
      if (completion) await link('layout_has_utility', 'layout', 'utility')
    }
    const counts = [
      ['Bedroom', b.Bedrooms],
      ['Full Bathroom', b['Full Baths']],
      ['Half Bathroom / Powder Room', b['Half Baths']],
      ['Family Room', b['Family Rooms']],
    ]
    if (completion === '100')
      for (const [kind, value] of counts) {
        if (!value) continue
        if (!/^\d{1,2}$/.test(value)) throw Error('Invalid room count')
        for (let i = 0; i < Number(value); i++) {
          const key = 'layout_room_' + ++spaceIndex
          await emit(
            'layout',
            key,
            {
              ...blankLayout,
              is_finished: true,
              is_exterior: false,
              space_type: kind,
              space_type_index: '1.' + spaceIndex,
            },
            'residential',
          )
          await link('property_has_layout', 'property', key)
          await link('layout_has_layout', 'layout', key)
        }
      }
  }
  const seenOwners = new Set()
  let index = 0,
    mailLinked = false
  for (const label of owners) {
    for (const [type, record] of parties(label)) {
      const identity = JSON.stringify(record)
      if (seenOwners.has(identity)) continue
      seenOwners.add(identity)
      const key = type + '_owner_' + ++index
      await emit(type, key, record, primary)
      await link(type + '_has_property', key, 'property')
      if (label !== recipient || !mailLine || !mailPlace) continue
      const place = /^([A-Z][A-Z .'-]*) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
        mailPlace,
      )
      if (!place || place[3] === '00000') continue
      if (!mailLinked) {
        let mailing
        try {
          mailing = address(mailLine)
        } catch {
          continue
        }
        delete mailing.county_name
        Object.assign(mailing, {
          city_name: place[1],
          state_code: place[2],
          postal_code: place[3],
          plus_four_postal_code: place[4] || null,
        })
        await emit(
          'normalized_address',
          'normalized_address_mail',
          mailing,
          primary,
        )
        mailLinked = true
      }
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }

  {
    const years = new Map()
    function tax(y) {
      if (!/^(19|20)\d\d$/.test(y) || y > year) throw invalidSourceRecord;
      if (!years.has(y))
        years.set(y, {
          tax_year: Number(y),
          property_building_amount: null,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        })
      return years.get(y)
    }
    const history = 'value-history',
      current = 'valuesall-current',
      prior = 'tax-summary-prior',
      charges = 'taxsum-clermont'
    const values = table(pages[history], 'Value History')
    if (
      values.shift()?.join('|') !==
        'Tax Year|Tax Roll|Land|Building|Total|CAUV' ||
      !values.length
    )
      throw invalidSourceRecord;
    for (const row of values) {
      const [y, roll] = row
      if (row.length !== 6 || roll !== 'RP_OH' || years.has(y))
        throw invalidSourceRecord;
      const [land, building, total, cauv] = row.slice(2).map(amount)
      if (land + building !== total) throw Error('Valuation total conflict')
      Object.assign(tax(y), {
        property_land_amount: land,
        property_building_amount: building,
        property_market_value_amount: total,
        agricultural_valuation_amount: cauv,
      })
    }
    const now = years.get(year)
    const app = pairs(pages[current], 'Appraised Value ' + year + ' (100%)')
    const assessed = pairs(pages[current], 'Assessed Value ' + year + ' (35%)')
    if (
      !now ||
      amount(app['Land Value']) !== now.property_land_amount ||
      amount(app['Building Value']) !== now.property_building_amount ||
      amount(app['Total Value']) !== now.property_market_value_amount ||
      amount(app.CAUV) !== now.agricultural_valuation_amount ||
      amount(assessed['Land Value']) + amount(assessed['Building Value']) !==
        amount(assessed['Total Value'])
    )
      throw invalidSourceRecord;
    now.property_assessed_value_amount = amount(assessed['Total Value'])
    if (site['Gross Tax Rate']) {
      if (!/^\d+(?:\.\d+)?$/.test(site['Gross Tax Rate']))
        throw invalidSourceRecord;
      now.millage_rate = Number(site['Gross Tax Rate'])
    }
    const annual = table(pages[charges], 'Tax History', true)
    if (
      annual.length
        ? annual.shift().join('|') !==
          'Year|Project Number|Delinquent Amount|1st Half Amount|2nd Half Amount|Total'
        : !pages[charges]('body').text().includes('-- No Data --')
    )
      throw invalidSourceRecord;
    const cents = (s) => {
      if (!/^-?\$(?:\d{1,3}(?:,\d{3})+|\d*)\.\d\d$/.test(s))
        throw Error('Invalid tax charge')
      return Number(s.replace(/[$,.]/g, ''))
    }
    const annualKeys = new Map()
    for (const row of annual) {
      const [y, project] = row
      const [delinquent, first, second, total] = row.slice(2).map(cents)
      if (row.length !== 6 || first + second + delinquent !== total)
        throw invalidSourceRecord;
      // Project assessments and delinquent carryover are not current real tax.
      if (project !== 'REAL') continue
      if (annualKeys.has(y) || first + second < 0)
        throw Error('Ambiguous real tax')
      tax(y).yearly_tax_amount = (first + second) / 100
      annualKeys.set(y, charges)
    }
    const prev = table(pages[prior], 'Tax Summary (Prior Year)', true)
    if (prev.length) {
      if (
        prev.shift().join('|') !==
        'Rolltype|Effective Year|Project|Cycle|Original Charge|Adjustments|Payments|Total'
      )
        throw invalidSourceRecord;
      const totals = prev.pop()
      const sum = [0, 0, 0, 0]
      let real = 0
      const halves = new Set()
      const previous = String(Number(year) - 1)
      for (const row of prev) {
        const [roll, y, project, cycle] = row
        const nums = row.slice(4).map(cents)
        if (
          row.length !== 8 ||
          roll !== 'RP_OH' ||
          y !== previous ||
          nums[0] + nums[1] + nums[2] !== nums[3]
        )
          throw invalidSourceRecord;
        nums.forEach((n, i) => (sum[i] += n))
        if (project) continue
        if (!['1', '2'].includes(cycle) || halves.has(cycle))
          throw Error('Ambiguous cycle')
        halves.add(cycle)
        real += nums[0] + nums[1]
      }
      if (
        totals?.[0] !== 'Total:' ||
        totals.length !== 8 ||
        sum.some((v, i) => v !== cents(totals[i + 4])) ||
        halves.size !== 2 ||
        real < 0 ||
        annualKeys.has(previous)
      )
        throw Error('Prior summary total conflict')
      tax(previous).yearly_tax_amount = real / 100
      annualKeys.set(previous, prior)
    } else if (
      (years.size > 1 || pages[prior]('.DataletData').length) &&
      !pages[prior]('body').text().includes('-- No Data --')
    )
      throw invalidSourceRecord;

    for (const key of [history, current, charges, prior]) await fileFor(key)
    for (const [y, record] of years) {
      const name = 'tax_' + y
      const keys = [
        ...(record.property_building_amount !== null ? [history] : []),
        ...(annualKeys.has(y) ? [annualKeys.get(y)] : []),
        ...(y === year ? [current, primary] : []),
      ]
      await emit('tax', name, record, ...keys)
      await link('property_has_tax', 'property', name)
      if (y === year && site['District Name']) {
        await emit(
          'tax_jurisdiction',
          'tax_jurisdiction',
          { jurisdiction_name: site['District Name'], jurisdiction_type: null },
          primary,
        )
        await link('tax_has_tax_jurisdiction', name, 'tax_jurisdiction')
      }
    }
  }
  {
    const main = 'sales-clermont'
    const list = table(pages[main], 'Sales History')
    const rows = list.slice(1)
    if (
      list[0]?.join('|') !== 'Date|Amount|Seller|Buyer' ||
      !rows.length ||
      rows.length !==
        captures.filter((c) => c.name.startsWith('sales-clermont')).length
    )
      throw invalidSourceRecord;
    const seen = new Set(),
      partyMap = new Map()
    let previous
    for (const [idx, row] of rows.entries()) {
      const key = keyFor('sales_clermont', idx + 1),
        $ = pages[key]
      if (JSON.stringify(table($, 'Sales History')) !== JSON.stringify(list))
        throw invalidSourceRecord;
      const sale = pairs($, 'Sales/Transfers')
      const date = sale['Sale Date']
      const parts = /^(\d\d)-([A-Z]{3})-((?:18|19|20)\d\d)$/.exec(date)
      if (!parts) throw Error('Missing sale date')
      const month =
        'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'
          .split(' ')
          .indexOf(parts[2]) + 1
      const iso =
        parts[3] + '-' + String(month).padStart(2, '0') + '-' + parts[1]
      if (
        !month ||
        new Date(iso).toISOString().slice(0, 10) !== iso ||
        ['1899-12-30', '1900-01-01', '1970-01-01'].includes(iso) ||
        Date.parse(iso) > Date.now() ||
        (previous && iso > previous)
      )
        throw invalidSourceRecord;
      previous = iso
      const price = (s) => (s === '' ? null : amount(s))
      if (
        row.length !== 4 ||
        row[0] !== date.slice(0, 7) + date.slice(-2) ||
        price(sale['Sale Amount']) !== price(row[1]) ||
        sale.Seller !== row[2] ||
        sale.Buyer !== row[3] ||
        seen.has(iso)
      )
        throw invalidSourceRecord;
      seen.add(iso)
      const name = 'sales_history_' + (idx + 1)
      // The sale card does not identify parcel count or allocate the consideration.
      await emit(
        'sales_history',
        name,
        { ownership_transfer_date: iso },
        key,
        ...(idx ? [main] : []),
      )
      await link('property_has_sales_history', 'property', name)
      const file = await fileFor(key)

      const reference = sale['Deed Book/Page']
      if (reference) {
        const match = /^(\d+)\/(\d+)$/.exec(reference)
        if (!match) throw Error('Unexpected book/page')
        const deed = 'deed_' + (idx + 1)
        await emit('deed', deed, { book: match[1], page: match[2] }, key)
        await link('sales_history_has_deed', name, deed)
        await link('deed_has_file', deed, file)
        const anchors = $('table[id="Sales/Transfers"] a[href]')
        if (anchors.length) {
          const href = anchors.attr('href')
          const rec =
            /^https:\/\/countyfusion2\.kofiletech\.us\/countyweb\/imageView\.do\?data=OR\|(\d+)\|(\d+)&showDetail=true&countyname=ClermontOH$/.exec(
              href,
            )
          if (
            anchors.length !== 1 ||
            !rec ||
            Number(rec[1]) !== Number(match[1]) ||
            Number(rec[2]) !== Number(match[2])
          )
            throw Error('Deed link conflict')
          const ref = 'file_recording_' + (idx + 1)
          await emit(
            'file',
            ref,
            {
              name: 'Clermont Recorder reference ' + reference,
              original_url: href.replaceAll('|', '%7C'),
            },
            key,
          )
          await link('deed_has_file', deed, ref)
        }
      }
      for (const label of [sale.Seller, sale.Buyer]) {
        for (const [type, record] of parties(label)) {
          const identity = JSON.stringify(record)
          if (!partyMap.has(identity))
            partyMap.set(identity, { type, record, links: new Map() })
          partyMap.get(identity).links.set(name, key)
        }
      }
    }
    let count = 0
    for (const { type, record, links } of partyMap.values()) {
      const person = type + '_sale_' + ++count
      await emit(type, person, record, ...links.values())
      for (const name of links.keys())
        await link('sales_history_has_' + type, name, person)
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
