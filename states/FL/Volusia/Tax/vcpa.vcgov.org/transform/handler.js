import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'))
  const field = (label) =>
    text(
      $('strong:contains("' + label + '")')
        .first()
        .parent()
        .next(),
    )
  const request = input.captures.captures.find((c) => c.name === 'appraiser').request
  const id = field('Parcel ID:')
  if (
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    field('Alternate Key:') !== request.multiValueQueryString.altkey[0]
  )
    throw Error('Invalid VCPA report identity')
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'relationship_' + from + '_' + to,
      from,
      to,
    })
  await writeJson('source_http_request', request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.appraiser,
    )
  }
  async function entity(type, name, data) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  const use = field('Property Use:').slice(0, 2)
  const count = field('Building Count:')
  const legal = text(
    $('#section-description strong:contains("Legal Description")').first().parent(),
  ).replace(/^Legal Description\s*/, '')
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: ['04', '05'].includes(use)
      ? 'Unit'
      : use === '02' && count === '1'
        ? 'ManufacturedHome'
        : Number(count) > 0
          ? 'Building'
          : 'LandParcel',
  }
  if (['01', '02', '03', '04', '05', '08'].includes(use))
    property.property_usage_type = 'Residential'
  const units = field('Living Units:')
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  // VCPA repeats each residential building in a separate mobile section.
  const cards = $('#section-land > .nomobile h5')
    .filter((_, h) => /^Card \(Bldg\) #:\s*\d+$/.test(text($(h))))
    .toArray()
  const familyCounts = cards.map((h) => {
    const label = $(h).next().find('strong:contains("Description:")').first()
    return Number(text(label.parent().next()).match(/^R([1-4])\s*-/)?.[1])
  })
  if (
    !property.number_of_units &&
    cards.length === Number(count) &&
    cards.length &&
    familyCounts.every(Number.isInteger)
  ) {
    property.number_of_units = familyCounts.reduce((sum, n) => sum + n, 0)
  }
  if (Number(count) > 0) property.build_status = 'Improved'
  if (use === '08') {
    property.structure_form =
      count === '1' && familyCounts[0] === 3
        ? 'Triplex'
        : count === '1' && familyCounts[0] === 2
          ? 'Duplex'
          : 'MultiFamilyLessThan10'
  }
  const year = field('Year Built:') || field('Built / Effective Year:').split('/')[0].trim()
  if (count === '1' && /^[12]\d{3}$/.test(year))
    property.property_structure_built_year = Number(year)
  const subdivision = field('Subdivision Name:')
  if (subdivision) property.subdivision = subdivision
  await entity('property', 'property', property)

  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(/^([^,]+),\s*([A-Z '-]+?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/)
  if (!parts) throw Error('Missing or ambiguous VCPA physical address')
  const street = parts[1].replace(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/, '')
  const tokens = street.split(/\s+/)
  const number = /^\d+[A-Z-]*$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    tokens.length > 1 &&
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (!tokens.length || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  await entity('normalized_address', 'normalized_address', {
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[2],
    postal_code: parts[3],
    plus_four_postal_code: parts[4] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: parts[1].match(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/)?.[1] || null,
    route_number: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const [township, range, section] = field('Township-Range-Section:').split(/\s*-\s*/)
  const [, block, lot] = field('Subdivision-Block-Lot:').split(/\s*-\s*/)
  if (!township || !range || !section) throw Error('Missing VCPA township, range or section')
  const lat = $('#ycoord').attr('value')
  const lon = $('#xcoord').attr('value')
  const point =
    lat &&
    lon &&
    Math.abs(Number(lat)) <= 90 &&
    Math.abs(Number(lon)) <= 180 &&
    (Number(lat) || Number(lon))
      ? { latitude: Number(lat), longitude: Number(lon) }
      : null
  await entity('location', 'location', {
    ...point,
    township,
    range,
    section,
    block: block || null,
    lot: lot || null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', 'file', {
    name: 'Volusia County Property Appraiser report ' + id,
    original_url: request.url + '/?altkey=' + field('Alternate Key:') + '&report=appraiser',
  })
  await link('property_has_file', 'property', 'file')

  function rows(selector, width) {
    const result = []
    $(selector).each((_, row) => {
      const cells = []
      $(row)
        .children('div')
        .each((_, cell) => cells.push(text($(cell))))
      if (cells.length !== width) throw Error('Unexpected VCPA columns in ' + selector)
      result.push(cells)
    })
    if (!result.length) throw Error('No VCPA records in ' + selector)
    return result
  }
  function money(raw) {
    if (!raw || raw === '-') return null
    const value = raw.replace(/[$,]/g, '')
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error('Invalid VCPA dollar amount')
    return Number(value)
  }
  // Capture the authority directory, including the report's leading-zero codes.
  // Its figures are working estimates and must not be joined to past assessments.
  let primaryAuthority = false
  for (const row of $('#taxAuthority > .row').toArray()) {
    const columns = $(row).children('div')
    if (columns.length !== 8) continue
    const code = text(columns.eq(0))
    const title = text(columns.eq(1))
    const fund = columns.eq(0).attr('title')
    if (!/^\d+$/.test(code) || !title) continue
    const category = /PORT AUTHORITY/.test(title)
      ? 'Port Authority'
      : /HOSPITAL AUTHORITY/.test(title)
        ? 'Hospital District'
        : /WATER MANAGEMENT DISTRICT/.test(title)
          ? 'Water District'
          : /NAVIGATION DISTRICT/.test(title)
            ? 'Special District'
            : {
                'Municipality Fund': 'Municipal',
                'County Fund': 'County',
                'School Fund': 'School District',
              }[fund]
    const name = 'tax_authority_' + code
    await entity('tax_authority', name, {
      authority_account_identifier: code,
      authority_name: title,
      authority_category: category ?? null,
    })
    // The property relationship is singular. Each row also links to the report.
    if (!primaryAuthority && fund === 'County Fund' && title === 'GENERAL FUND') {
      await link('property_has_tax_authority', 'property', name)
      primaryAuthority = true
    }
  }
  // Only certified years. The working roll above this table is provisional.
  for (const [year, land, building, just, assessed, exemptions, taxable, hxSavings] of rows(
    '#previousYears > .row',
    8,
  )) {
    if (!/^\d{4}$/.test(year)) throw Error('Invalid VCPA tax year')
    const tax = {
      tax_year: Number(year),
      property_building_amount: money(building),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    for (const [name, raw] of Object.entries({
      property_land_amount: land,
      property_market_value_amount: just,
      property_assessed_value_amount: assessed,
      property_exemption_amount: exemptions,
      county_taxable_value_amount: taxable,
      // HX savings is the homestead assessment cap benefit, separate from exemptions.
      homestead_cap_loss_amount: hxSavings,
    })) {
      const value = money(raw)
      if (value !== null) tax[name] = value
    }
    const rate = field(year + ' Final Millage Rate:')
    if (/^\d+(?:\.\d+)?$/.test(rate)) tax.millage_rate = Number(rate)
    const name = 'tax_' + year
    await entity('tax', name, tax)
    await link('tax_has_file', name, 'file')
    await link('property_has_tax', 'property', name)
  }
}
