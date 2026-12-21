import { load } from 'cheerio'
const root = 'https://www.pamartinfl.gov/app/search/'
const pin = /^\d{2}-\d{2}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{5}-\d$/
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  const row = data.records?.[0]
  if (
    !pin.test(id) ||
    data.total !== 1 ||
    data.records?.length !== 1 ||
    row.PIN !== id ||
    row.PCNLink !== id.replace(/-/g, '') ||
    !Number.isSafeInteger(row.AIN) ||
    row.AIN < 1
  )
    throw invalidSourceRecord;
  return row
}
function checkCard($, row) {
  const headers = $('.building-table tr').filter(
    (_, tr) => $(tr).find('strong').first().text().trim() === 'PIN',
  )
  if (!headers.length) throw Error('Property card header missing')
  headers.each((_, tr) => {
    const cells = $(tr)
      .find('td')
      .toArray()
      .map((td) => clean($(td).clone().children('strong').remove().end().text()))
    if (
      cells[0] !== row.PIN ||
      cells[1] !== String(row.AIN) ||
      !cells[2] ||
      cells[2] !== clean(row.SitusAddress) ||
      cells[2] !== clean(row.FullSitusAddress)
    )
      throw invalidSourceRecord;
  })
  if (
    $('.parcel-map-frame').attr('data-pcn') !== row.PCNLink ||
    $('.parcel-map-frame').attr('data-ain') !== String(row.AIN)
  )
    throw invalidSourceRecord;
}
function address(street, city, postal, state = 'FL', site = true) {
  const line = clean(street).toUpperCase()
  city = clean(city).toUpperCase()
  const a =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ALY|AVE|BLVD|BND|BR|CIR|CRES|CSWY|CT|CTR|CV|DR|FRK|HOLW|HWY|ISLE|KNL|KNLS|LN|LOOP|MEWS|OVAL|PARK|PASS|PATH|PIKE|PKWY|PL|PLZ|PT|RD|RUN|SQ|ST|TER|TRCE|TRL|VLG|VW|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  const z = postal && /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !a ||
    !/[A-Z]/.test(a[3]) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    [a[3], city, a[6]].some(
      (v) =>
        v &&
        /^(?:X+|0+|NA|TBD|NONE|NULL|UNK|NO ADDRESS|NO NAME|PRIVATE)$|\b(?:CONFIDENTIAL|EXEMPT|VACANT|REDACTED|UNASSIGNED|UNKNOWN|UNNAMED|WITHHELD|NOT ASSIGNED|UNIT|APT|STE|SUITE)\b/.test(
          v,
        ),
    ) ||
    (postal && (!z || /^0+$/.test(z[1]) || (site && !/^3[234]/.test(z[1]))))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: site ? 'Martin' : undefined,
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: a[3],
    street_suffix_type: a[4][0] + a[4].slice(1).toLowerCase(),
    street_post_directional_text: a[5] || null,
    unit_identifier: a[6] || null,
    city_name: city,
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}
function field($, scope, label) {
  const labels = $(scope)
    .find('strong')
    .filter((_, el) => clean($(el).text()) === label)
  if (labels.length !== 1) throw Error('Expected unique ' + label)
  return clean(labels.parent().clone().children('strong').remove().end().text())
}
function table($, selector, header) {
  const table = $(selector)
  const rows = table
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => clean($(td).text())),
    )
  if (
    table.length !== 1 ||
    rows.shift()?.join('|') !== header ||
    rows.some((row) => row.length !== header.split('|').length)
  )
    throw invalidSourceRecord;
  return rows
}
function amount(s) {
  if (!/^\$ ?(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.00)?$/.test(s)) throw Error('Invalid dollar field ' + s)
  return Number(s.replace(/[$ ,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const query = captures.find((c) => c.name === 'parcel')?.request,
    card = captures.find((c) => c.name === 'card')?.request
  const q = query?.multiValueQueryString
  if (
    captures.length !== 2 ||
    query?.method !== 'GET' ||
    query.url !== root + 'real-property' ||
    Object.keys(q || {}).length !== 3 ||
    q.search?.length !== 1 ||
    String(q.format) !== 'json' ||
    String(q.searchField) !== 'parcelId'
  )
    throw invalidSourceRecord;
  const r = parcel(JSON.parse(await readCapture('parcel')), q.search[0])
  if (card?.method !== 'GET' || card.url !== root + 'view/' + r.AIN || card.multiValueQueryString)
    throw Error('Wrong card request')
  const $ = load(await readCapture('card'))
  checkCard($, r)
  const info = (label) => field($, '.general-info', label)
  const legal = clean(r.LegalDescription)
  if (
    info('Parcel ID') !== r.PIN ||
    info('Account Number') !== String(r.AIN) ||
    info('Property Address') !== clean(r.SitusAddress) ||
    info('Use Code/Property Class') !== clean(r.PropertyUseClass) ||
    !legal ||
    clean($('.full-legal-description td').clone().find('span').remove().end().text()) !== legal
  )
    throw invalidSourceRecord;
  const city = clean(r.SitusCity),
    suffix = ' ' + city + ' FL',
    site = clean(r.SitusAddress)
  if (!city || !site.endsWith(suffix)) throw invalidSourceRecord;
  // The card has no property postal code. Never use the owner mailing ZIP.
  let street = site.slice(0, -suffix.length)
  // These attached residences append the unit letter directly after the suffix.
  if (/Single Family - Attached|Condominium/i.test(r.PropertyUseClass))
    street = street.replace(/ ([A-DF-MO-RT-VX-Z])$/, ' UNIT $1')
  const addr = address(street, city, null)
  const unit = /\b(?:CONDO(?:MINIUM)? )?UNIT (?:NO\.? )?([A-Z0-9-]+)\b/i.exec(legal)
  if (
    (unit && unit[1] !== addr.unit_identifier) ||
    (/condominium/i.test(r.PropertyUseClass) && !addr.unit_identifier)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  for (const c of captures) {
    const name = 'source_http_request_' + c.name
    await writeJson(name, c.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[c.name])
  }
  async function emit(type, value, name = type, sources = ['parcel', 'card']) {
    await writeJson(name, value)
    for (const s of sources) await link(type + '_has_source_http_request', name, 'source_http_request_' + s)
  }
  const buildings = $('.building-information').toArray()
  const prop = {
    parcel_identifier: r.PIN,
    property_legal_description_text: legal,
    property_type: addr.unit_identifier ? 'Unit' : buildings.length ? 'Building' : 'LandParcel',
  }
  if (clean(r.Subdivision) && !/^(?:N\/A|NONE|UNKNOWN)$/i.test(clean(r.Subdivision)))
    prop.subdivision = clean(r.Subdivision)
  if (/Single Family|Condominium|Residential|Duplex|Townhouse/i.test(r.PropertyUseClass))
    prop.property_usage_type = 'Residential'
  if (/Condominium/i.test(r.PropertyUseClass)) prop.ownership_estate_type = 'Condominium'
  const units = buildings.map((b) => field($, b, 'Number of Units'))
  if (units.length && units.every((n) => /^[1-9]\d*$/.test(n)))
    prop.number_of_units = units.reduce((s, x) => s + Number(x), 0)
  if (buildings.length) {
    const years = new Set(buildings.map((b) => field($, b, 'Year Built')))
    const year = Number([...years][0])
    if (years.size === 1 && Number.isInteger(year) && year > 1700 && year <= r.TaxYear)
      prop.property_structure_built_year = year
    prop.build_status = 'Improved'
  }
  await emit('property', prop)
  await emit('normalized_address', addr)
  await link('property_has_address', 'property', 'normalized_address')
  const latitude = Number(r.YCoordinates),
    longitude = Number(r.XCoordinates)
  const point = latitude || longitude
  if (
    point &&
    (!(latitude > 26 && latitude < 28 && longitude < -79 && longitude > -82) ||
      Number($('.parcel-map-frame').attr('data-x')) !== longitude ||
      Number($('.parcel-map-frame').attr('data-y')) !== latitude)
  )
    throw invalidSourceRecord;
  const location = { section: null, township: null, range: null, block: null }
  if (point) Object.assign(location, { latitude, longitude })
  for (const [k, regex] of [
    ['lot', /\bLOT (?:NO\.? )?([A-Z0-9]+)\b(?! ?(?:&|AND|THRU|-))/gi],
    ['block', /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/gi],
  ]) {
    const hits = [...legal.matchAll(regex)]
    if (hits.length === 1) location[k] = hits[0][1]
  }
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  const file = { name: 'Martin County property card ' + r.PIN, original_url: card.url }
  const transactions = table(
    $,
    '.sale-history-table table',
    'Sale Date|Sale Price|Grantor (Seller)|Deed Type|Doc Num|Book & Page',
  )
  const seen = new Set(),
    sales = []
  let previousDay
  for (const [day, price, seller, type, doc, bp] of transactions) {
    const amountPaid = amount(price)
    // The trailing 1/1/01 zero row without any recording or deed is a placeholder.
    if (
      day === '1/1/01' &&
      !amountPaid &&
      !type &&
      !doc &&
      !bp &&
      /^SELLER - see file for name$/i.test(seller)
    )
      continue
    const m = /^(\d\d?)\/(\d\d?)\/(\d\d)$/.exec(day)
    if (!m) throw Error('Missing sale date')
    const [book, page] = bp ? bp.split(' ') : []
    if ((bp && !/^\d+ \d+$/.test(bp)) || (!bp && !/^\d+$/.test(doc))) throw Error('Unclear deed reference')
    // The current sale in the JSON has a four-digit year. The descending card table
    // uses two digits. Resolve each prior sale within the rolling century ending there.
    let year = Number(clean(r.SaleDate).slice(0, 4))
    if (!Number.isInteger(year) || year < 1900 || year > r.TaxYear + 1) throw invalidSourceRecord;
    const tail = '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    year = 100 * Math.floor(year / 100) + Number(m[3])
    if (previousDay && year + tail > previousDay) year -= 100
    const date = year + tail
    if (
      year < 1900 ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    if (!sales.length) {
      const current = (k) => field($, '.current-sale', k)
      if (
        current('Sale Date') !== day ||
        amount(current('Sale Price')) !== amountPaid ||
        current('Deed Type') !== type ||
        current('Doc Num') !== doc ||
        current('Book & Page') !== bp
      )
        throw invalidSourceRecord;
    }
    if (
      !sales.length &&
      (date !== r.SaleDate.slice(0, 10) ||
        amountPaid !== r.SalePrice ||
        doc !== clean(r.InstrumentNum) ||
        (book || '') !== clean(r.Book) ||
        (page || '') !== clean(r.Page) ||
        type !== clean(r.DeedType))
    )
      throw invalidSourceRecord;
    if (previousDay && Number(previousDay.slice(0, 4)) - year > 80)
      throw invalidSourceRecord;
    previousDay = date
    const instrument = /^\d+$/.test(doc) ? doc : undefined
    for (const key of [bp && 'BP' + bp, instrument && 'I' + instrument].filter(Boolean)) {
      if (seen.has(key)) throw Error('Repeated recording')
      seen.add(key)
    }
    // Legacy alphabetical document markers cannot verify parcel-specific allocation.
    const aggregate =
      (doc && !instrument) ||
      /multi[ -]?(?:parcel|lot)|multiple (?:parcel|lot)|bulk sale|combined sale|more than one parcel/i.test(
        [type, seller, legal].join(' '),
      )
    sales.push({
      date,
      price: !aggregate && amountPaid > 0 ? amountPaid : undefined,
      type,
      instrument,
      book,
      page,
      seller,
      doc,
    })
  }
  await emit('parcel', { parcel_identifier: r.PIN })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('file', file, 'file', ['card'])
  await link('property_has_file', 'property', 'file')
  if (point) {
    await emit('geometry', { latitude, longitude })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (
    typeof r.LegalAcres === 'number' &&
    r.LegalAcres > 0 &&
    Math.abs(+info('Acres') - r.LegalAcres) > 0.00051
  )
    throw Error('Lot size conflict')
  if (typeof r.LegalAcres === 'number' && r.LegalAcres > 0) {
    await emit(
      'lot',
      {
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
        lot_size_acre: r.LegalAcres,
        lot_type: r.LegalAcres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      },
      'lot',
      ['parcel'],
    )
    await link('property_has_lot', 'property', 'lot')
  }
  // The card uses surname-first indexing. Do not treat trustees, ambiguous joint
  // entries or company fragments as individually identified people.
  const parties = new Map()
  function identify(name) {
    if (
      !name ||
      /\b(?:ET AL|TTEE|TRUSTEE|ESTATE|LIVING|REVOCABLE|EXEMPT|UNKNOWN|REDACTED|SELLER|WITHHELD|CONFIDENTIAL|EXECUTOR|FBO)\b/i.test(
        name,
      )
    )
      return
    if (
      /\b(?:LLC|INC|INCORPORATED|LP|LTD|BANK|COMPANY|CORPORATION|ASSOCIATION|CORP)\.?$/.test(name) &&
      !/(?:LLC|INC|LP|CORP)\.? (?:&|AND) |\//.test(name)
    )
      return ['company', { name, sunbiz_document_number: null }]
    if (
      !/^[A-Z]{2,},? [A-Z]{2,}(?: [A-Z]+)?(?: (?:JR|SR|II|III|IV))?$/.test(name) ||
      /\b(?:AND|OF|THE|TR|TRUST|TRS|LLP|LP|INC|LTD|LLC|BANK|CO|REALTY|GROUP|PROPERTY|PROPERTIES|HOMES|INVESTMENTS|HOLDINGS|ASSOCIATES|COUNTY|SERVICES|CORP|FOUNDATION|ASSOC|NATIONAL|STATE|CITY|UNITED)\b/.test(
        name,
      )
    )
      return
    const parts = name.replace(',', '').split(' ')
    const suffix = /^(JR|SR|II|III|IV)$/.test(parts.at(-1)) ? parts.pop() : null
    const [last_name, first_name, middle_name] = parts.map((w) => w[0] + w.slice(1).toLowerCase())
    return [
      'person',
      {
        first_name,
        last_name,
        middle_name: middle_name || null,
        prefix_name: null,
        suffix_name: suffix === 'JR' ? 'Jr.' : suffix === 'SR' ? 'Sr.' : suffix,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }
  async function party(raw, transaction) {
    const item = identify(clean(raw))
    if (!item) return
    const [kind, value] = item
    const key = JSON.stringify(value)
    let name = parties.get(key)
    if (!name) {
      name = kind + '_' + parties.size
      await emit(kind, value, name, transaction ? ['card'] : ['parcel', 'card'])
      parties.set(key, name)
    }
    if (transaction) await link('sales_history_has_' + kind, transaction, name)
    else {
      await link(kind + '_has_property', name, 'property')
      if (mail) await link(kind + '_has_mailing_address', name, 'normalized_address_mail')
    }
  }
  const owners = [...new Set([clean(r.PrimaryOwner), clean(r.SecondaryOwner)].filter(Boolean))]
  const cardOwners = clean(
    $('.general-info strong')
      .filter((_, el) => clean($(el).text()) === 'Property Owners')
      .parent()
      .clone()
      .find('br')
      .replaceWith(' ')
      .end()
      .text(),
  )
  if (owners.length && cardOwners !== 'Property Owners ' + owners.join(' '))
    throw Error('Owner names disagree')
  let mail
  if (
    owners.some(identify) &&
    !clean(r.MailAddrLine2) &&
    !clean(r.MailAddrLine3) &&
    /^(?:US|USA|UNITED STATES)?$/i.test(clean(r.MailCountry))
  ) {
    const m = /^([A-Z '-]+) (FL) (\d{5}(?:-\d{4})?)$/.exec(clean(r.MailCityStateZip))
    if (
      m &&
      (!r.FullMailingAddress ||
        clean(r.FullMailingAddress) === clean(r.MailAddrLine1 + ' ' + r.MailCityStateZip))
    ) {
      try {
        mail = address(r.MailAddrLine1, m[1], m[3], m[2], false)
      } catch {}
      if (mail) await emit('normalized_address', mail, 'normalized_address_mail', ['parcel'])
    }
  }
  for (const owner of owners) await party(owner)
  if (buildings.length) {
    const allFinished = field($, '#improvements', 'Total Finished Area')
    const finishedTotal = buildings.reduce(
      (sum, b) => sum + Number(field($, b, 'Finished Area').replace(/,| SF/g, '')),
      0,
    )
    if (Number(allFinished.replace(/,| SF/g, '')) !== finishedTotal) throw Error('Finished area conflict')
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
      number_of_buildings: buildings.length,
    }
    const stories = Number(field($, '#improvements', 'Max Stories'))
    if (buildings.length === 1 && stories > 0 && Number.isFinite(stories))
      structure.number_of_stories = stories
    const same = (label) => {
      const values = new Set(buildings.map((b) => field($, b, label)))
      return values.size === 1 ? [...values][0] : ''
    }
    if (same('Wall') === 'Concrete block') structure.primary_framing_material = 'Concrete Block'
    if (same('Exterior Cover') === 'Stucco') structure.exterior_wall_material_primary = 'Stucco'
    if (same('Roof Cover') === 'Cement tile') {
      structure.roof_covering_material = 'Concrete Tile'
      structure.roof_material_type = 'Tile'
    } else if (/shingle|^Comp sh /i.test(same('Roof Cover'))) structure.roof_material_type = 'Shingle'
    else if (/metal/i.test(same('Roof Cover'))) structure.roof_material_type = 'Metal'
    await emit('structure', structure, 'structure', ['card'])
    await link('property_has_structure', 'property', 'structure')
    const legends = $('#improvements .features-yard-items').filter(
      (_, el) => clean($(el).find('h2').text()) === 'Sketched Area Legend',
    )
    let n = 0
    if (legends.length && legends.length !== buildings.length) throw Error('Ambiguous building sketches')
    for (const [i, legend] of legends.toArray().entries()) {
      const areas = table($, $(legend).find('table'), 'Sub Area|Description|Area|Finished Area')
      const sf = (s) => (/^\d[\d,]*(?: SF)?$/.test(s) ? Number(s.replace(/,| SF/g, '')) : NaN)
      const total = areas.reduce((sum, a) => sum + sf(a[3]), 0)
      if (!Number.isFinite(total) || total !== sf(field($, buildings[i], 'Finished Area')))
        throw invalidSourceRecord;
      // Only explicit sketched areas with all or none of their own area finished.
      // Bedroom and bath counts have no separate finish evidence.
      for (const [, description, area, finished] of areas) {
        const kind = {
          Dwelling: 'Living Area',
          'Open Masonry Porch': 'Open Porch',
          'Open Masonry Porch Screened': 'Screened Porch',
          'Brick Patio': 'Patio',
          'Concrete Patio': 'Patio',
          'Attached Garage': 'Attached Garage',
        }[description]
        const size = sf(area),
          done = sf(finished)
        if (!kind || !(size > 0) || !(done === size || done === 0)) continue
        const name = 'layout_' + ++n
        const layout = {
          flooring_material_type: null,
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
          space_type: kind,
          space_type_index: String(n),
          size_square_feet: size,
          building_number: i + 1,
          is_finished: done === size,
          is_exterior: ['Open Porch', 'Screened Porch', 'Patio'].includes(kind),
        }
        await emit('layout', layout, name, ['card'])
        await link('property_has_layout', 'property', name)
        await link('layout_has_structure', name, 'structure')
      }
    }
  }
  for (const [i, s] of sales.entries()) {
    const name = 'sales_history_' + i
    await emit(
      'sales_history',
      { ownership_transfer_date: s.date, purchase_price_amount: s.price },
      name,
      i ? ['card'] : ['parcel', 'card'],
    )
    await link('property_has_sales_history', 'property', name)
    const type = s.type.replace(/^NC-/i, '')
    const deed_type = /^(?:Wd Full Covenant and )?Warranty Deed$/i.test(type)
      ? 'Warranty Deed'
      : /^Special Warrantl?y Deed$/i.test(type)
        ? 'Special Warranty Deed'
        : /^Quit ?Claim Deed$/i.test(type)
          ? 'Quitclaim Deed'
          : undefined
    const deed = 'deed_' + i
    await emit('deed', { deed_type, book: s.book, page: s.page, instrument_number: s.instrument }, deed, [
      'card',
    ])
    await link('sales_history_has_deed', name, deed)
    await link('deed_has_file', deed, 'file')
    await party(s.seller, name)
  }
  await emit(
    'tax_jurisdiction',
    { jurisdiction_name: 'Martin County', jurisdiction_type: 'County' },
    'tax_jurisdiction',
    ['card'],
  )
  const history = table(
    $,
    '.value-history-table table',
    'Year|Land Value|Improvement Value|Market Value|Value Not Taxed|Assessed Value|County Exemptions|County Taxable Value',
  )
  if (!history.length || !Number.isInteger(r.TaxYear) || r.TaxYear < 1900 || +history[0][0] !== r.TaxYear)
    throw Error('Missing current assessment')
  let previous = Infinity
  for (const [year, ...values] of history) {
    const [land, building, market, notTaxed, assessed, exempt, taxable] = values.map(amount)
    if (
      !/^\d{4}$/.test(year) ||
      +year >= previous ||
      +year < 1900 ||
      land + building !== market ||
      market - notTaxed !== assessed ||
      assessed - exempt !== taxable
    )
      throw invalidSourceRecord;
    if (
      +year === r.TaxYear &&
      [
        'LandMarketValue',
        'ImprovementMarketValue',
        'TotalMarketValue',
        'ValueNotTaxed',
        'AssessedValue',
        'TotalCountyExemptions',
        'CountyTaxableValue',
      ].some((k, i) => r[k] !== amount(values[i]))
    )
      throw invalidSourceRecord;
    if (+year === r.TaxYear) {
      const latest = (k) => field($, '.current-value', k)
      if (
        latest('Year') !== year ||
        [
          'Land Value',
          'Improvement Value',
          'Market Value',
          'Value Not Taxed',
          'Assessed Value',
          'Total County Exemptions',
          'County Taxable Value',
        ].some((k, i) => amount(latest(k)) !== amount(values[i]))
      )
        throw invalidSourceRecord;
    }
    previous = +year
    const name = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: +year,
        property_land_amount: land,
        property_building_amount: building,
        property_market_value_amount: market,
        property_assessed_value_amount: assessed,
        property_exemption_amount: exempt,
        county_taxable_value_amount: taxable,
        property_taxable_value_amount: taxable,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      name,
      +year === r.TaxYear ? ['parcel', 'card'] : ['card'],
    )
    await link('property_has_tax', 'property', name)
    await link('tax_has_tax_jurisdiction', name, 'tax_jurisdiction')
    if (exempt > 0) {
      await emit(
        'tax_exemption',
        { tax_year: +year, exemption_value: exempt, taxable_value_amount: taxable, exemption_type: null },
        'tax_exemption_' + year,
        ['card'],
      )
      await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption_' + year)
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
