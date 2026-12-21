// Andover, MA Archive Center, Building Permits Issued (AMID 70).
const url = 'https://andoverma.gov/ArchiveCenter/ViewFile/Item/'
const archives = { 2025: '2638', 2026: '2866' }
function calendar(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    !archives[s.slice(0, 4)]
  )
    throw invalidSourceRecord;
  return s
}
function parse(text, year) {
  // Quoted descriptions can include commas, line breaks and doubled quotes.
  const table = []
  let row = [],
    field = '',
    quoted = false,
    closed = false
  const csv = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i] ?? '\n'
    if (quoted) {
      if (c !== '"') field += c
      else if (csv[i + 1] === '"') {
        i++
        field += '"'
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',' || c === '\n') {
      row.push(field)
      field = ''
      closed = false
      if (c === '\n') {
        if (row.length !== 1 || row[0] !== '') table.push(row)
        row = []
      }
    } else if (closed) throw Error('Malformed quoted CSV field')
    else if (c === '"' && !field) quoted = true
    else field += c
  }
  const header = table.shift()
  if (
    quoted ||
    header?.join('|') !==
      'Record #|Record Type|Permit For|Project Cost|Total Paid|Owner Name|Building Type|Occupancy Type|Mbl|Street No|Street Name|Unit|Work Description|Permit/License Issued Date'
  )
    throw invalidSourceRecord;
  const records = new Map()
  for (const fields of table) {
    const id = fields[0]
    if (
      fields.length !== header.length ||
      !/^([A-Z0-9]+-)*[A-Z0-9]+$/.test(id) ||
      fields[1].trim() !== 'Building Permit' ||
      !fields[13].startsWith(year + '-') ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [AP]M$/.test(fields[13])
    )
      throw invalidSourceRecord;
    calendar(fields[13].slice(0, 10))
    const value = Object.fromEntries(header.map((key, i) => [key, fields[i]]))
    if (
      records.has(id) &&
      JSON.stringify(records.get(id)) !== JSON.stringify(value)
    )
      throw invalidSourceRecord;
    records.set(id, value)
  }
  if (!records.size) throw Error('Empty annual archive')
  return records
}
const issued = (r) => r['Permit/License Issued Date'].slice(0, 10)
const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
// MassGIS town numbers validate a reported CITY. Never fill a missing CITY from TOWN_ID.
const municipalities =
  'AMESBURY|ANDOVER|BEVERLY|BOXFORD|DANVERS|ESSEX|GEORGETOWN|GLOUCESTER|GROVELAND|HAMILTON|HAVERHILL|IPSWICH|LAWRENCE|LYNN|LYNNFIELD|MANCHESTER|MARBLEHEAD|MERRIMAC|METHUEN|MIDDLETON|NAHANT|NEWBURY|NEWBURYPORT|NORTH ANDOVER|PEABODY|ROCKPORT|ROWLEY|SALEM|SALISBURY|SAUGUS|SWAMPSCOTT|TOPSFIELD|WENHAM|WEST NEWBURY'.split(
    '|',
  )
function classify(row) {
  const work = clean(row['Permit For']),
    desc = clean(row['Work Description']),
    use = row['Occupancy Type']
  let type = 'GeneralBuilding'
  if (/ROOFING/.test(work)) type = 'Roofing'
  else if (work === 'SWIMMING POOL') type = 'PoolSpaInstallation'
  else if (work.includes('SOLAR')) type = 'Solar'
  else if (/WINDOWS|SIDING|DOORS/.test(work))
    type = 'ExteriorOpeningsAndFinishes'
  else if (/^FIRE (?:ALARM|SPRINKLER)/.test(work)) type = 'FireProtectionSystem'
  else if (/^DEMOLITION|^RAZE$/.test(work)) type = 'Demolition'
  else if (/^ADDITION|^DADD$/.test(work)) type = 'BuildingAddition'
  else if (/^NEW BUILDING/.test(work))
    type = /^1\d\d-/.test(use)
      ? 'ResidentialConstruction'
      : /^3\d\d-/.test(use)
        ? 'CommercialConstruction'
        : type
  let action = null
  if (type === 'Demolition') action = 'Remove'
  else if (type === 'BuildingAddition') action = 'Addition'
  else if (/^NEW BUILDING|NEW INSTALLATION|NEW CONSTRUCTION/.test(work))
    action = 'New'
  else if (/\b(?:REPLACE|REPLACEMENT|REPLACING|RE-?ROOF)\b/.test(desc))
    action = 'Replacement'
  else if (/PROPERTY DAMAGE & REPAIR/.test(work)) action = 'Repair'
  else if (/^ALTERATIONS|^DALT$/.test(work)) action = 'Alteration'
  else if (type === 'PoolSpaInstallation' && /\bINSTALL(?:ATION)?\b/.test(desc))
    action = 'New'
  return { improvement_type: type, improvement_action: action }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [cap] = input.captures.captures
  const req = cap?.request
  const year = Object.keys(archives).find((y) => req?.url === url + archives[y])
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'archive' ||
    !year ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const r = parse(await readCapture('archive'), year).get(
    input.captures.request_identifier,
  )
  if (!r) throw Error('Missing selected building permit')
  const street = clean(r['Street Name']),
    number = clean(r['Street No']),
    unit = clean(r.Unit).replace(
      /^(?:(?:UNIT|APT|SUITE|STE)\s+)?#\s*|^(?:UNIT|APT|STE|SUITE)\s+/,
      '',
    )
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    bad.test(street) ||
    /\b(?:UNIT|APT|UNITS|SUITE|STE|LOT)\b|#/.test(street) ||
    (clean(r.Unit) &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) ||
        bad.test(unit) ||
        /^(?:0+|NA|REAR|SIDE|TBA|UNIT|APT|PENDING)$/.test(unit))) ||
    (/^102-/.test(r['Occupancy Type']) && !unit)
  )
    throw invalidSourceRecord;
  const namedUnits = [
    ...clean(r['Work Description']).matchAll(
      /\b(?:UNIT|APT|SUITE)\s+#?([A-Z]?\d+[A-Z]?)\b/g,
    ),
  ].map((m) => m[1])
  if (namedUnits.some((u) => u !== unit))
    throw invalidSourceRecord;
  const address = {
    country_code: 'US',
    state_code: 'MA',
    county_name: 'Essex',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    ...streetParts(street),
    unit_identifier: unit || null,
    route_number: null,
  }
  const permit = {
    permit_number: r['Record #'],
    permit_issue_date: issued(r),
    ...classify(r),
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  const paid = r['Total Paid'].trim()
  if (/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(paid))
    permit.fee = Number(paid.replace(/[$,]/g, ''))
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.archive,
  )
  await emit('property_improvement', permit)
  await emit('normalized_address', address)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name: 'Andover building permits ' + year + '.csv',
    original_url: url + archives[year],
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const id = r.Mbl.trim()
  if (/^\d+ \d+ [A-Z0-9]+(?: [A-Z0-9]+)?$/.test(id) && /[1-9]/.test(id)) {
    await emit('parcel', { parcel_identifier: id })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
    const code = r['Occupancy Type'].split('-')[0]
    if (['101', '102', '104', '105'].includes(code)) {
      const property = {
        parcel_identifier: id,
        property_type: code === '102' ? 'Unit' : 'Building',
        property_usage_type: 'Residential',
        property_legal_description_text: null,
      }
      if (code === '102') property.ownership_estate_type = 'Condominium'
      if (code === '104') property.structure_form = 'Duplex'
      if (code === '105') property.structure_form = 'Triplex'
      await emit('property', property)
      await link(
        'property_has_property_improvement',
        'property',
        'property_improvement',
      )
    }
  }
  const style = [
    'Colonial',
    'Ranch',
    'Contemporary',
    'Victorian',
    'Tudor',
    'Craftsman',
    'Farmhouse',
  ].find(
    (s) => s.toUpperCase() === clean(r['Building Type']).replace(/^\d+-/, ''),
  )
  if (style) {
    const structure = Object.fromEntries(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
        .split(' ')
        .map((k) => [k, null]),
    )
    structure.architectural_style_type = style
    await emit('structure', structure)
    await link(
      'property_improvement_has_structure',
      'property_improvement',
      'structure',
    )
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
