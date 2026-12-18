import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

function appraiserReport($, input) {
  const captures = input.captures.captures.filter((c) => c.name === 'appraiser')
  const request = captures[0]?.request
  const query = request?.multiValueQueryString
  const value = (label) => $('strong').filter((_, el) => text($(el)) === label)
  function field(label) {
    const match = value(label)
    if (match.length > 1) throw Error('Conflicting VCPA labels for ' + label)
    return text(match.parent().next())
  }
  const id = field('Parcel ID:')
  const key = field('Alternate Key:')
  if (
    captures.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== 'https://vcpa.vcgov.org/parcel/export' ||
    query?.report?.length !== 1 ||
    query.report[0] !== 'appraiser' ||
    query.altkey?.length !== 1 ||
    query.altkey[0] !== key ||
    $('input[id="altkey"]').length !== 1 ||
    $('input[id="altkey"]').attr('value') !== key ||
    !/^\d{7}$/.test(key) ||
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    /^0+$/.test(id)
  )
    throw Error('Invalid VCPA report identity')

  const selected = input.captures.request_identifier
  if (selected != null && ![id, key].includes(selected.trim().toUpperCase().replace(/-/g, '')))
    throw Error('Requested parcel does not match VCPA report')
  const useLabel = field('Property Use:')
  const use = useLabel.match(/^(\d{2})\d{2}\s*-/)?.[1]
  if ($('[id="section-description"]').length > 1) throw Error('Ambiguous VCPA property description')
  const legal = text(
    $('#section-description strong')
      .filter((_, el) => text($(el)) === 'Legal Description')
      .parent(),
  ).replace(/^Legal Description\s*/, '')
  const situsCell = value('Physical Address:').parent().next()
  if (situsCell.find('br').length) throw Error('Ambiguous VCPA situs')
  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(
    /^([1-9]\d*[A-Z]?)\s+([^,]+),\s*([A-Z][A-Z .'-]*?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/,
  )
  if (
    !parts ||
    parts[4] === '00000' ||
    !/[A-Z]{2}/.test(parts[3]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX)\b/.test(
      situs,
    )
  )
    throw Error('Missing or ambiguous VCPA physical address')
  const unitMatch = parts[2].match(
    /\s+(?:#\s*|(?:APT|UNIT|STE|SUITE)\.?\s+#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/,
  )
  const unit = unitMatch?.[1] ?? null
  if (unit && /^(?:0+|NA|TBD|NONE|UNKNOWN)$/.test(unit)) throw Error('Unsupported VCPA unit')
  const street = unitMatch ? parts[2].slice(0, unitMatch.index) : parts[2]
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || /\b(?:UNIT|APT|SUITE|STE|BLDG)\b/.test(street))
    throw Error('Ambiguous VCPA street or unit')
  if (use === '04' || use === '05' || /\b(?:CONDO(?:MINIUM)?|CO-?OP)\b/i.test(useLabel)) {
    const legalUnit = legal
      .toUpperCase()
      .match(
        /^(?:\d{1,2}-\d{1,2}-\d{1,2}\s+)?(?:UNIT|APARTMENT|APT)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/,
      )?.[1]
    if (!unit || (legalUnit && unit !== legalUnit)) throw Error('Missing or conflicting VCPA unit')
  }
  const tokens = street.split(/\s+/)
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (/\b(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|RD|PL|WAY|TER|TRL)\s+\d+[A-Z]*$/.test(street))
    throw Error('Unlabeled second address or unit')
  if (!/[A-Z]/.test(tokens.join(' ')) || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  const address = {
    street_number: parts[1],
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[3],
    postal_code: parts[4],
    plus_four_postal_code: parts[5] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit,
    route_number: null,
  }
  return { id, request, field, address, use, legal }
}

function date(raw) {
  const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (!m || m[3] === '0000') throw Error('Missing or malformed source date')
  const iso = m[3] + '-' + m[1] + '-' + m[2]
  const parsed = new Date(iso + 'T00:00:00Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso)
    throw Error('Invalid calendar date')
  return iso
}

function transfers($) {
  const table = $('#section-sales > .nomobile')
  const headers = table
    .children('.row')
    .children('div')
    .children('strong')
    .toArray()
    .map((el) => text($(el)))
  if (
    table.length !== 1 ||
    text(table.find('h5')) !== 'Sales History' ||
    headers.join('|') !==
      'Book/Page|Instrument No.|Sale Date|Deed Type|Qualified/Unqualified|Vacant/Improved|Sale Price'
  )
    throw Error('Unexpected VCPA sales table')
  const result = []
  for (const row of table.children('.row.rounded:not(.parcel-title)').toArray()) {
    const cells = $(row).children('div')
    if (cells.length !== 7) throw Error('Unexpected VCPA sale columns')
    const [reference, instrument, when, kind, , , price] = cells.toArray().map((el) => text($(el)))
    // The history also includes non-conveyances such as death certificates.
    if (!/^[A-Z0-9]+-[A-Z '-]*DEED$|^CT-CERTIFICATE OF TITLE$|^PR1-PERSONAL REP$/.test(kind))
      continue
    const refs = reference.match(/^(\d+)\s*\/\s*(\d+)$/)
    const href = cells.eq(1).find('a').attr('href')?.trim()
    const target = href?.match(/[?&]i=(\d+)(?:&|$)/)?.[1]
    if (
      (!refs && !instrument) ||
      (instrument && !/^\d{10}$/.test(instrument)) ||
      (instrument && href && target !== instrument)
    )
      throw Error('Unverified VCPA transfer reference')
    const sale = { ownership_transfer_date: date(when) }
    if (price && price !== '-' && kind !== 'CT-CERTIFICATE OF TITLE') {
      if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(price))
        throw Error('Invalid VCPA sale price')
      sale.purchase_price_amount = Number(price.replace(/[$,]/g, ''))
    }
    result.push({ refs, instrument, kind, sale })
  }
  return result
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'))
  const { id, request, field, address, use, legal } = appraiserReport($, input)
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
  const count = field('Building Count:')
  if (!/^(?:0|[1-9]\d*)$/.test(count)) throw Error('Missing or invalid VCPA building count')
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
    return {
      'R1 - Single Family': 1,
      'R2 - Two Family': 2,
      'R3 - Three Family': 3,
      'R4 - Four Family': 4,
    }[text(label.parent().next())]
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
  if (use === '08' && count === '1' && property.number_of_units > 1) {
    property.structure_form =
      { 2: 'Duplex', 3: 'Triplex', 4: 'Quadplex' }[property.number_of_units] ?? 'MultiFamily5Plus'
  }
  if (count === '1') {
    const labels = $('#section-land > .nomobile, #commercial')
      .find('strong')
      .filter((_, el) => ['Year Built:', 'Built / Effective Year:'].includes(text($(el))))
    const year = text(labels.parent().next()).split('/')[0].trim()
    if (labels.length === 1 && /^[12]\d{3}$/.test(year))
      property.property_structure_built_year = Number(year)
  }
  const subdivision = field('Subdivision Name:')
  if (subdivision) property.subdivision = subdivision
  await entity('property', 'property', property)

  await entity('normalized_address', 'normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  const [township, range, section] = field('Township-Range-Section:').split(/\s*-\s*/)
  const [, block, lot] = field('Subdivision-Block-Lot:').split(/\s*-\s*/)
  if (![township, range, section].every((part) => /^\d{1,2}$/.test(part)))
    throw Error('Missing VCPA township, range or section')
  const lat = $('#ycoord').attr('value')
  const lon = $('#xcoord').attr('value')
  const point =
    lat &&
    lon &&
    Math.abs(Number(lat)) <= 90 &&
    Math.abs(Number(lon)) <= 180 &&
    Number(lat) > 0 &&
    Number(lon) < 0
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

  const sales = transfers($)
  if (!sales.length) throw Error('No supported VCPA transfers')
  for (const [index, { sale }] of sales.entries()) {
    const name = 'sales_history_' + index
    await entity('sales_history', name, sale)
    // The group allows a single direct sale. Every transfer links to the same parcel report request.
    if (index === 0) await link('sales_history_has_file', name, 'file')
    if (index === 0) await link('property_has_sales_history', 'property', name)
  }
}
