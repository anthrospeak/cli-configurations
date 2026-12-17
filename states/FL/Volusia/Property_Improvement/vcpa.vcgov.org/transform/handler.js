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
  function date(raw) {
    if (!raw) return null
    const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
    if (!m) throw Error('Unexpected VCPA date')
    return m[3] + '-' + m[1] + '-' + m[2]
  }
  // VCPA republishes a subset of local permits. Amount is project value, not a fee.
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
    [/\b(?:SFR\s+NC|INSTALL NEW)\b|\bSOLAR\b.*\bINSTALLATION\b/, 'New'],
  ]
  await entity('file', 'file', {
    name: 'Volusia County Property Appraiser report ' + id,
    original_url: request.url + '/?altkey=' + field('Alternate Key:') + '&report=appraiser',
  })
  await entity('parcel', 'parcel', { parcel_identifier: id })
  const permits = rows('#permitSummary > .row', 4)
  for (const [index, [when, number, description]] of permits.entries()) {
    if (!number) throw Error('Missing VCPA permit number')
    const work = description.toUpperCase()
    const name = 'property_improvement_' + index
    await entity('property_improvement', name, {
      permit_number: number,
      permit_issue_date: date(when),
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
