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
  // This secondary source labels the column Date, without specifying issuance or completion.
  const table = $('[id="permitSummary"]')
  const header = table
    .prev()
    .find('strong')
    .toArray()
    .map((el) => text($(el)))
  if (
    table.length !== 1 ||
    header.join('|') !== 'Date|Number|Description|Amount' ||
    text(table.prev().prev().prev().find('h5')) !== 'Permit Summary'
  )
    throw Error('Unexpected VCPA permit table')
  const categories = [
    [/\b(?:SOLAR|PV PANEL)\b/, 'Solar'],
    [/\b(?:PROPANE|GAS PIPING)\b/, 'GasInstallation'],
    [/\b(?:HEAT PUMP|TON HPS?)\b/, 'MechanicalHVAC'],
    [/\b(?:STORY ADDITION|BUILDING ADDITION)\b/, 'BuildingAddition'],
    [/\bSFR\s+NC\b/, 'ResidentialConstruction'],
    [/\b(?:BLOCK KNEE WALLS?|ADDITIONS?\s*\/\s*ALTERATION)/, 'GeneralBuilding'],
    [/\b(?:RE[ -]?)?ROOF/, 'Roofing'],
    [/\b(?:HVAC|A\/C|AIR CONDITION)/, 'MechanicalHVAC'],
    [/\bELECTRIC/, 'Electrical'],
    [/\bPLUMB/, 'Plumbing'],
    [/\bFENC/, 'Fencing'],
    [/\b(?:SOFFIT|FASCIA|WINDOW|SIDING)/, 'ExteriorOpeningsAndFinishes'],
    [/\bDEMOLITION\b/, 'Demolition'],
  ]
  const actions = [
    [/\bRE[ -]?ROOF|\bREPLACE|\bCHANGE[ -]?OUT\b/, 'Replacement'],
    [/\bREPAIR/, 'Repair'],
    [/\b(?:STORY|BUILDING) ADDITION\b/, 'Addition'],
    [/\b(?:SFR\s+NC|INSTALL NEW)\b/, 'New'],
  ]
  await entity('file', 'file', {
    name: 'Volusia County Property Appraiser report ' + id,
    original_url: request.url + '/?altkey=' + field('Alternate Key:') + '&report=appraiser',
  })
  await entity('parcel', 'parcel', { parcel_identifier: id })
  const permits = rows('#permitSummary > .row', 4)
  const numbers = new Set()
  for (const [index, [when, number, description]] of permits.entries()) {
    if (!/\d/.test(number) || /^0+$/.test(number)) throw Error('Missing VCPA permit number')
    if (numbers.has(number)) throw Error('Duplicate VCPA permit number')
    numbers.add(number)
    date(when)
    const work = description.toUpperCase()
    // Reject an explicit address in the description that contradicts the report situs.
    const site = work.match(
      /\b(\d+[A-Z]?)\s+(?:([NSEW]{1,2})\.?\s+)?([A-Z]+(?:\s+[A-Z]+){0,3})\s+(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|RD|PL|WAY|TER|TRL)\b/,
    )
    if (
      site &&
      (site[1] !== address.street_number ||
        (site[2] && site[2] !== address.street_pre_directional_text) ||
        site[3] !== address.street_name ||
        site[4] !== address.street_suffix_type?.toUpperCase())
    )
      throw Error('Conflicting permit situs')
    const explicitUnit = work.match(/\b(?:APT|SUITE|UNIT)\s+#?([A-Z]*\d[A-Z0-9-]*)\b/)?.[1]
    if (explicitUnit && explicitUnit !== address.unit_identifier)
      throw Error('Conflicting permit unit')
    const name = 'property_improvement_' + index
    await entity('property_improvement', name, {
      permit_number: number,
      permit_issue_date: null,
      improvement_type: categories.find(([pattern]) => pattern.test(work))?.[1] ?? null,
      improvement_action: actions.find(([pattern]) => pattern.test(work))?.[1] ?? null,
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    })
    await link('property_improvement_has_file', name, 'file')
    await link('property_has_property_improvement', 'property', name)
    // The parcel and address links are singular in this group.
    if (index === 0) await link('property_improvement_has_address', name, 'normalized_address')
    if (index === 0) await link('parcel_has_property_improvement', 'parcel', name)
  }
}
