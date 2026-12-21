import { load } from 'cheerio'
const origin = 'https://co-catawba-nc.smartgovcommunity.com'
const search = origin + '/ApplicationPublic/ApplicationSearchAdvanced'
const landing = origin + '/PermittingPublic/PermitLandingPagePublic/Index/'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const guid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
const types = {
  'Residential New Single Family Permit': ['ResidentialConstruction', 'New'],
  'Residential Duplex or Townhouse Permit': ['ResidentialConstruction'],
  'Residential Accessory Structure Permit': ['ResidentialConstruction'],
  'Residential Alteration Permit': ['ResidentialConstruction', 'Alteration'],
  'Residential Addition Permit': ['BuildingAddition', 'Addition'],
  'Commercial Alteration Permit': ['CommercialConstruction', 'Alteration'],
  'Commercial New Construction Permit': ['CommercialConstruction', 'New'],
  'Residential Pool or Spa Permit': ['PoolSpaInstallation'],
  'Mechanical/HVAC Permit': ['MechanicalHVAC'],
  'Ventilation Permit': ['MechanicalHVAC'],
  'Electrical Permit': ['Electrical'],
  'Plumbing Permit': ['Plumbing'],
  'Gas Piping Permit': ['GasInstallation'],
  'Demolition Permit': ['Demolition', 'Remove'],
  'Well Permit': ['WellPermit'],
}
const parseDay = (value) => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(value))
  if (!match) throw Error('Invalid portal date')
  const day = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
  if (new Date(day).toISOString().slice(0, 10) !== day) throw invalidSourceRecord;
  return day
}
const validID = (id) => /^(?!0+$)\d{12}(?:\d{4})?$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|AND|OR|PO BOX|MULTIPLE|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw invalidSourceRecord;
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw invalidSourceRecord;
  unit = unit || printed || null
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit)))
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    city_name: city,
    county_name: 'Catawba',
    state_code: 'NC',
    country_code: 'US',
  }
}
function readPermit($) {
  function one(selector) {
    const el = $(selector)
    if (el.length !== 1) throw Error('Expected one ' + selector)
    return clean(el.text())
  }
  const id = $('input#Id').attr('value')
  if (!guid.test(id) || $('input#Id').length !== 1 || $('input[name="_conv"]').attr('value') !== '1')
    throw invalidSourceRecord;
  const loc = $('.project-section-field-label').filter((i, x) => clean($(x).text()) === 'Location')
  const row = loc.closest('tr').next('tr'),
    next = row.next('tr')
  const street = clean(row.children('td').first().text())
  const city = clean(next.children('td').first().text())
  const parcel = next.find('a[aria-label^="parcel "]'),
    pin = clean(parcel.text())
  if (
    loc.length !== 1 ||
    clean(row.children('td').eq(1).text()) !== 'Parcel' ||
    parcel.length !== 1 ||
    !validID(pin) ||
    parcel.attr('aria-label') !== 'parcel ' + pin ||
    !/^[A-Z][A-Z '-]*, NC 28[0-9]{3}(?:-\d{4})?$/i.test(city)
  )
    throw invalidSourceRecord;
  const primary = $('#section_ParcelsSection_panel tbody tr')
  if (
    primary.length !== 1 ||
    clean(primary.find('td a').first().text()) !== pin ||
    upper(primary.children('td').eq(2).text()) !== upper(street + ' ' + city) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NULL|NONE|UNK|NA)\b/.test(upper(city))
  )
    throw invalidSourceRecord;
  const field = (label) => {
    const cells = $('.project-section-field-label').filter((i, x) => clean($(x).text()) === label)
    if (cells.length !== 1 || !cells.next().hasClass('project-section-field-value'))
      throw Error('Missing ' + label)
    const v = clean(cells.next().text())
    return v === '- -' ? null : parseDay(v)
  }
  const submitted = field('Submitted'),
    issued = field('Issued'),
    closed = field('Closed')
  if (!issued || (submitted && submitted > issued) || (closed && closed < issued))
    throw Error('Missing or inconsistent issue date')
  const type = one('.case-header-title'),
    number = one('[aria-label="Record number"] > span')
  const status = one('.case-header-status-badge')
  if (!/^[A-Z0-9-]+$/.test(number) || !type || !status) throw Error('Incomplete permit header')
  if (!Object.hasOwn(types, type)) throw Error('Unsupported permit type')
  const place = city.slice(0, city.lastIndexOf(' '))
  return {
    id,
    type,
    number,
    street,
    place,
    issued,
    closed,
    submitted,
    status,
    pin,
    site: address(street, city.split(' ').pop(), upper(place.split(',')[0])),
  }
}
async function writer(ctx, request, title) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', name)
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  await emit('file', {
    name: title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  return { link, emit, attach }
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const caps = input.captures.captures,
    request = caps[0]?.request
  const $ = load(await readCapture('source'))
  const a = readPermit($)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'source' ||
    request?.method !== 'GET' ||
    request.url !== landing + a.id ||
    Object.keys(request.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const [kind, action] = types[a.type]
  const status = /^Permit Issued\b/i.test(a.status)
    ? 'Permitted'
    : /^Cancelled$/i.test(a.status)
      ? 'Cancelled'
      : null
  if (!status && !(a.status === 'Closed' && a.closed)) throw Error('Unrecognized permit status')
  const { emit, link } = await writer(ctx, request, 'Catawba County ' + a.type + ' ' + a.number)
  const pi = 'property_improvement'
  const cert = $('.control-group').filter((_, element) =>
    /^Contractor Certification:/.test(clean($(element).find('label').first().text())),
  )
  const general =
    cert.length === 1 &&
    /^Choice A [–-] General Contractor$/i.test(clean(cert.find('input').first().attr('value')))
  await emit(pi, {
    permit_number: a.number,
    application_received_date: a.submitted,
    permit_issue_date: a.issued,
    permit_close_date: a.closed,
    improvement_status: status,
    improvement_type: kind,
    improvement_action: action || null,
    completion_date: null,
    contractor_type: general ? 'GeneralContractor' : null,
  })
  await emit('normalized_address', a.site)
  await emit('parcel', { parcel_identifier: a.pin })
  await link('parcel_has_property_improvement', 'parcel', pi)
  await link('property_improvement_has_address', pi, 'normalized_address')
  await link('property_improvement_has_file', pi, 'file')
  let n = 0
  for (const radio of $('input[name="primary-contractor-radio"]').toArray()) {
    const cells = $(radio).closest('tr').children('td')
    const company = clean(cells.first().find('span').first().text())
    if (!/\b(?:INC|LLC|LTD|CORP|COMPANY|LLP|LP)\.?(?: DBA \([^)]+\))?$/i.test(company)) continue
    const contractor = await emit(
      'company',
      { name: company, sunbiz_document_number: null },
      'company_' + ++n,
    )
    await link('property_improvement_has_contractor', pi, contractor)
    const m = /^(\d+)(?: [A-Z0-9, -]+)? Expires On: (\d+\/\d+\/\d{4})$/.exec(clean(cells.eq(1).text()))
    if (m) {
      const license = await emit(
        'license',
        { license_identifier: m[1], license_expiration_date: parseDay(m[2]) },
        'license_' + n,
      )
      await link('contractor_has_license', contractor, license)
    }
  }
  const work = upper($('#ProjectDescription').text())
  // An explicit revision supersedes the original plan. Omit unresolved conflicting heights.
  const revised = /\bREVISED [0-9/]+[^*]*?DWELLING TO BE (\d(?:\.5)?)[ -]STOR(?:Y|IES)\b/.exec(work)
  const heights = new Set([...work.matchAll(/\b(\d(?:\.5)?)[ -]STOR(?:Y|IES)\b/g)].map((m) => m[1]))
  const stories = Number(revised?.[1] || (heights.size === 1 ? [...heights][0] : 0))
  const slab = /\bON (?:A )?(?:MONOLITHIC |MONO)?SLAB\b/.test(work)
  const crawl = /\bON (?:A )?CRAWL ?SPACE\b/.test(work)
  if (action === 'New' && (stories || slab || crawl)) {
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
    if (stories > 0) structure.number_of_stories = stories
    if (slab !== crawl) structure.foundation_type = slab ? 'Slab on Grade' : 'Crawl Space'
    await emit('structure', structure)
    await link('property_improvement_has_structure', pi, 'structure')
  }
  if (/\b(?:NATURAL GAS HEAT|HEAT PUMP)\b/.test(work)) {
    const utility = {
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
    if (/\bNATURAL GAS HEAT\b/.test(work)) utility.heating_fuel_type = 'NaturalGas'
    if (/\bHEAT PUMP\b/.test(work)) utility.heating_system_type = 'HeatPump'
    await emit('utility', utility)
    await link('property_improvement_has_utility', pi, 'utility')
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
