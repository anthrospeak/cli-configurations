const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0]?.attributes
  )
    throw invalidSourceRecord;
  return data.features[0].attributes
}
function checkId(id) {
  if (typeof id !== 'string' || !/^\d{11}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  return id
}

const url =
  'https://maps8.stlouis-mo.gov/arcgis/rest/services/BUILDING_DIVISION/Demolitions/MapServer/0/query'
function id(value) {
  if (typeof value !== 'string' || !/^DP-\d+-\d{2}$/.test(value))
    throw Error('Invalid issued city demolition permit identifier')
  return value
}
function query(number) {
  return {
    where: ["PermitNumber='" + id(number) + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0)
    throw Error('Missing or invalid demolition permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function permit(data, number) {
  const a = one(data)
  if (
    a.PermitNumber !== id(number) ||
    !['Issued', 'Completed'].includes(a.PermitStatus) ||
    !clean(a.ADDRESS)
  )
    throw invalidSourceRecord;
  if (a.ParcelID != null && a.ParcelID !== '') checkId(a.ParcelID)
  const issued = day(a.DateIssued)
  if (
    (a.DateSubmitted != null && day(a.DateSubmitted) > issued) ||
    (a.DateClosed != null && day(a.DateClosed) < issued)
  )
    throw Error('Conflicting demolition dates')
  return a
}

function address(line, zip = null, city = null, state = 'MO', mail = false) {
  const bad =
    /\b(?:UNKNOWN|NOT KNOWN|UNIDENTIFIED|UNDETERMINED|ADDRESS NOT FOUND|UNASSIGNED|UNNAMED|UNAVAILABLE|TBA|TBD|NONE|NULL|UNK|UNKN|NA|VACANT|TEST|NOT AVAILABLE|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNADDRESSED|PENDING|PLACEHOLDER)\b/
  const s = clean(line)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*?) (ST|AV|AVE|PL|BLVD|DR|LN|CT|CIR|RD|HWY|WAY|TER|PLZ|PKWY|SQ|TRL|WALK|ALY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+))?$/.exec(
      s,
    )
  if (
    !m ||
    bad.test(s) ||
    /\b(?:APT|UNITS?|STE|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    /^0+$/.test(m[3]) ||
    (m[6] && (!/^[A-Z0-9]/.test(m[6]) || /^0+$/.test(m[6])))
  )
    throw invalidSourceRecord;
  const z = clean(zip)
  if (z && !(mail ? /^(?!00000)\d{5}(-\d{4})?$/ : /^631\d{2}$/).test(z))
    throw Error('Invalid ZIP')
  if (
    mail &&
    (!/^[A-Z][A-Z .'-]+$/.test(city) ||
      bad.test(city) ||
      !/^[A-Z]{2}$/.test(state) ||
      !z)
  )
    throw Error('Invalid mailing locality')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type:
      m[4] === 'AV' ? 'Ave' : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: state,
    postal_code: z.slice(0, 5) || null,
    plus_four_postal_code: z.slice(6) || null,
    country_code: 'US',
    route_number: null,
    ...(mail ? {} : { county_name: 'St. Louis city' }),
  }
}

function output({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_source',
    )
  }
  const attach = async (type, value) => {
    await emit(type, value)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      type,
    )
  }
  const evidence = async (key, q, title) => {
    const caps = input.captures.captures.filter((c) => c.name === key),
      r = caps[0]?.request,
      actual = r?.multiValueQueryString ?? {}
    if (
      caps.length !== 1 ||
      r.method !== 'GET' ||
      r.url !== url ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some(
        (k) => JSON.stringify(actual[k]) !== JSON.stringify(q[k]),
      )
    )
      throw Error('Unexpected request for ' + key)
    const src = 'source_http_request_' + key
    await writeJson(src, r)
    await link(
      'source_http_request_has_source_document',
      src,
      input.capture_documents[key],
    )
    const original_url =
      url +
      '?' +
      Object.entries(q)
        .map(
          ([k, [v]]) =>
            k +
            '=' +
            encodeURIComponent(v)
              .replaceAll("'", '%27')
              .replaceAll('*', '%2A')
              .replaceAll('(', '%28')
              .replaceAll(')', '%29'),
        )
        .join('&')
    await writeJson('file_' + key, { name: title, original_url })
    await link('file_has_source_http_request', 'file_' + key, src)
    return JSON.parse(await readCapture(key))
  }
  return { emit, attach, link, evidence }
}

async function mapPreparedRecord(ctx) {
  const { emit, evidence, link } = output(ctx)
  const number = id(ctx.input.captures.request_identifier)
  if (ctx.input.captures.captures.length !== 1)
    throw invalidSourceRecord;
  const a = permit(
    await evidence(
      'source',
      query(number),
      'City of St. Louis Building Division demolition permit',
    ),
    number,
  )
  const site = address(a.ADDRESS)
  const legal = clean(a.LotDescription)
  if (
    /\b(?:UNITS?|APT|SUITE|CONDO)\b/.test(legal) ||
    /\b(?:UNIT|APT|SUITE) +#?[A-Z0-9-]+\b/.test(clean(a.StructureNotes))
  )
    throw invalidSourceRecord;
  await emit('normalized_address', site)
  const improvement = {
    permit_number: number,
    permit_issue_date: day(a.DateIssued),
    application_received_date:
      a.DateSubmitted == null ? null : day(a.DateSubmitted),
    permit_close_date: a.DateClosed == null ? null : day(a.DateClosed),
    completion_date: null,
    improvement_type: 'Demolition',
    improvement_action: 'Remove',
    improvement_status:
      a.PermitStatus === 'Completed' ? 'Completed' : 'Permitted',
    contractor_type: null,
  }
  if (/\bTORNADO DAMAGE(?:D)?\b/.test(clean(a.StructureNotes)))
    improvement.is_disaster_recovery = true
  await emit('property_improvement', improvement)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await link(
    'property_improvement_has_file',
    'property_improvement',
    'file_source',
  )
  if (a.ParcelID) {
    await emit('parcel', { parcel_identifier: a.ParcelID })
    await emit('property', {
      parcel_identifier: a.ParcelID,
      property_type: site.unit_identifier ? 'Unit' : 'LandParcel',
      property_legal_description_text: legal.replace(/,+$/, '') || null,
    })
    await link(
      'property_has_property_improvement',
      'property',
      'property_improvement',
    )
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
  }
  if (/\b(?:LLC|INC|CORP|LTD|LLP|LP)\.?$/.test(clean(a.ContractorName))) {
    await emit('company', {
      name: a.ContractorName.trim(),
      sunbiz_document_number: null,
    })
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
    )
  }
  const stories = [
    ...clean(a.StructureNotes).matchAll(
      /\b([1-9]\d?(?:\.5)?) *[- ]?STOR(?:Y|IES)\b/g,
    ),
  ]
  if (stories.length === 1) {
    const structure = Object.fromEntries(
      [
        'architectural_style_type',
        'attachment_type',
        'exterior_wall_material_primary',
        'exterior_wall_material_secondary',
        'exterior_wall_condition',
        'exterior_wall_insulation_type',
        'flooring_material_primary',
        'flooring_material_secondary',
        'subfloor_material',
        'flooring_condition',
        'interior_wall_structure_material',
        'interior_wall_surface_material_primary',
        'interior_wall_surface_material_secondary',
        'interior_wall_finish_primary',
        'interior_wall_finish_secondary',
        'interior_wall_condition',
        'roof_covering_material',
        'roof_underlayment_type',
        'roof_structure_material',
        'roof_design_type',
        'roof_condition',
        'roof_age_years',
        'gutters_material',
        'gutters_condition',
        'roof_material_type',
        'foundation_type',
        'foundation_material',
        'foundation_waterproofing',
        'foundation_condition',
        'ceiling_structure_material',
        'ceiling_surface_material',
        'ceiling_insulation_type',
        'ceiling_height_average',
        'ceiling_condition',
        'exterior_door_material',
        'interior_door_material',
        'window_frame_material',
        'window_glazing_type',
        'window_operation_type',
        'window_screen_material',
        'primary_framing_material',
        'secondary_framing_material',
        'structural_damage_indicators',
      ].map((k) => [k, null]),
    )
    structure.number_of_stories = Number(stories[0][1])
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
