const directory =
  'https://www.fayettevillenc.gov/files/sharedassets/main/v/1/development-services/documents/building-reports/'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function stamp(date) {
  if (
    typeof date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  return date.slice(5) + '-' + date.slice(2, 4)
}
// Only a complete published weekly interval is identifiable. No per-permit
// issue day is supplied in these files.
function report(from, to) {
  const path = 'weekly-building-report-' + stamp(from) + '-thru-' + stamp(to) + '.csv'
  const days = (Date.parse(to) - Date.parse(from)) / 86400000
  if (days !== 4 && days !== 6)
    throw Error('Supply the exact start and end of a published five- or seven-day report')
  return directory + path
}
function rows(csv) {
  const data = []
  let field = '',
    row = [],
    quoted = false,
    closed = false
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n'
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',' || c === '\n') {
      row.push(field.trim())
      field = ''
      closed = false
      if (c === '\n') {
        if (row.some(Boolean)) data.push(row)
        row = []
      }
    } else if (closed) throw Error('Invalid CSV after quoted value')
    else if (c === '"') {
      if (field) throw Error('Invalid CSV quote')
      quoted = true
    } else field += c
  }
  if (
    quoted ||
    data.shift()?.join(',') !==
      'Type,SubType,ProjectName,PemitNumber,Property,LotNumber,PropertyOwner,Contractor,Units,SquareFeet,EstimatedTotal'
  )
    throw Error('Invalid building report')
  const permits = new Map()
  for (const fields of data) {
    const id = fields[3]
    if (fields.length !== 11) throw Error('Incomplete permit row')
    if (!id && !fields.slice(0, 8).some(Boolean)) continue
    if (!/^(?:BLDG |DEM)20\d\d-\d{5}$/.test(id) || permits.has(id))
      throw invalidSourceRecord;
    permits.set(id, fields)
  }
  return permits
}
function situs(line) {
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|DR|RD|AVE|LN|CT|CIR|BLVD|PL|WAY|TRL|HWY|PKWY|MALL|TER|LOOP|RUN|PT|PATH)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|NONE|NULL|N A|NA|NO ADDRESS|NO SITUS|NO SITE|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNAVAILABLE|UNDETERMINED|UNDEVELOPED|TAX PARCEL|UNADDRESSED|TEMPORARY|UNDESIGNATED|TO BE DETERMINED|VARIOUS|UNDEFINED|TBD|TBA|PENDING|MULTIPLE|ADDRESS|UNIT|APT|STE|SUITE|LOT|BLOCK)\b/.test(
      m[3],
    ) ||
    /^(?:[A-Z]|\d+) /.test(m[3]) ||
    /\b\d+\b/.test(m[3]) ||
    (m[6] && /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|-+)$/.test(m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    county_name: 'Cumberland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function permit(fields) {
  if (!fields) throw Error('Permit not present')
  const [type, subtype, project, id, street, , , contractor] = fields
  if (/\bTEST\b/i.test(subtype + ' ' + project)) throw Error('Test permit')
  const address = situs(clean(street))
  const description = clean(project)
    .replace(/^CITY OF FAYETTEVILLE - /, '')
    .replace(/\./g, '')
    .replace(
      /\b(STREET|DRIVE|AVENUE|ROAD|LANE|COURT)\b/g,
      (s) => ({ STREET: 'ST', DRIVE: 'DR', AVENUE: 'AVE', ROAD: 'RD', LANE: 'LN', COURT: 'CT' })[s],
    )
  if (!description.startsWith(clean(street))) throw invalidSourceRecord;
  let tail = description.slice(clean(street).length)
  // The project can specify an individual unit after repeating the parcel street.
  // Only take one terminal unit with no other unit or building designation.
  const unit = /^(?: *- *([A-Z][A-Z '-]+))? (?:UNIT|APT|STE|SUITE) ([A-Z0-9-]+)$/.exec(tail)
  if (unit) {
    if (
      address.unit_identifier ||
      /\b(?:UNIT|SUITE|STE|APT|BLDG|BUILDING|LOT|TEST)\b/.test(unit[1] || '')
    )
      throw invalidSourceRecord;
    address.unit_identifier = situs(clean(street) + ' UNIT ' + unit[2]).unit_identifier
    tail = ''
  }
  const locality = /^(?: *- *[A-Z][A-Z '-]+)?[, ]+FAYETTEVILLE,? NC(?: (\d{5}))?$/.exec(tail)
  if (locality && !/\b(?:UNIT|SUITE|STE|APT|BLDG|BUILDING|LOT|TEST)\b/.test(tail))
    tail = ' FAYETTEVILLE NC' + (locality[1] ? ' ' + locality[1] : '')
  if (
    (tail &&
      !/^(?:,? FAYETTEVILLE,? NC(?: \d{5})?| NEW BUILD| *- *[A-Z][A-Z '-]+|, JOB \d+)$/.test(tail)) ||
    /\b(?:UNIT|SUITE|STE|APT|BLDG|BUILDING|LOT|TEST)\b|#/.test(tail)
  )
    throw invalidSourceRecord;
  const city = /^,? (FAYETTEVILLE),? NC(?: (\d{5}))?$/.exec(tail)
  if (city) {
    address.city_name = city[1]
    if (city[2] && !/^28\d{3}$/.test(city[2])) throw Error('Invalid postal code')
    address.postal_code = city[2] || null
  }
  let kind, action
  if (
    type === 'Single-Family Dwelling' &&
    /New Detached Single Family Home Construction$/.test(subtype)
  ) {
    kind = 'ResidentialConstruction'
    action = 'New'
  } else if (type === 'Fire Damage') {
    kind = 'GeneralBuilding'
    action = null
  } else if (type === 'Complete Demolition') {
    kind = 'Demolition'
    action = 'Remove'
  } else if (type === 'Renovation' || (!type && /\/(Interior|Exterior) Renovation$/.test(subtype))) {
    kind = 'GeneralBuilding'
    action = 'Alteration'
  } else throw Error('Unsupported building permit category')
  if ((kind === 'Demolition') !== id.startsWith('DEM')) throw invalidSourceRecord;
  const improvement = {
    permit_number: id,
    improvement_type: kind,
    improvement_action: action,
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  }
  // The names after the slash may identify a different contact. Only
  // use a legal business and its explicitly paired representative.
  const company = /^([^/]+?\b(?:LLC|INC|CORP)\.?)-([A-Z'-]+) ([A-Z'-]+)(?:\/|$)/.exec(clean(contractor))
  return { address, improvement, company, subtype }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const date = /^weekly-building-report-(\d\d-\d\d)-(\d\d)-thru-(\d\d-\d\d)-(\d\d)\.csv$/.exec(
    req?.url?.slice(directory.length),
  )
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    req.method !== 'GET' ||
    !date ||
    req.url !== report('20' + date[2] + '-' + date[1], '20' + date[4] + '-' + date[3]) ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const { address, improvement, company, subtype } = permit(
    rows(await readCapture('report')).get(input.captures.request_identifier),
  )
  let index = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++index })
  async function put(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await put('normalized_address', address)
  await put('property_improvement', improvement)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Fayetteville weekly building report ' + improvement.permit_number,
    original_url: req.url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const foundation = { Crawlspace: 'Crawl Space', 'Monolithic Slab': 'Slab on Grade' }[
    subtype.split('/')[0]
  ]
  const detached = improvement.improvement_type === 'ResidentialConstruction'
  if (foundation || detached) {
    const structure = Object.fromEntries(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
        .split(' ')
        .map((key) => [key, null]),
    )
    structure.foundation_type = foundation || null
    if (detached) structure.attachment_type = 'Detached'
    await put('structure', structure)
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
  }
  if (company) {
    await put('company', { name: company[1], sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    const title = (s) => s.toLowerCase().replace(/(^|['-])[a-z]/g, (c) => c.toUpperCase())
    await put('person', {
      first_name: title(company[2]),
      last_name: title(company[3]),
      middle_name: null,
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
    await link('contractor_has_person', 'company', 'person')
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
