// Permit Sonoma publishes two independent series. Never combine their fields.
// Construction lists by issue day. Fire rebuilding lists by opening day
// and admits only records that have already reached Issued or Finaled.
const series = [
  {
    url: 'https://data.sonomacounty.ca.gov/resource/88ms-k5e7.json',
    key: 'file_number',
    date: 'issued',
    status: 'status',
    type: 'application_type',
    parcel: 'assessors_parcel_number',
  },
  {
    url: 'https://data.sonomacounty.ca.gov/resource/652y-5ihx.json',
    key: 'record_id',
    date: 'date_opened',
    status: 'permit_status',
    type: 'record_type',
    parcel: 'parcel_number',
  },
]
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function date(s) {
  if (typeof s !== 'string' || !s.endsWith('T00:00:00.000')) throw Error('Expected Sonoma permit timestamp')
  return day(s.slice(0, 10))
}
function listing(r, s) {
  const number = r[s.key],
    status = r[s.status]
  if (
    typeof number !== 'string' ||
    !/^[A-Z]{3,6}\d{2}-\d{4,6}(?:\.[A-Z0-9]+)?$/.test(number) ||
    !['Issued', 'Finaled'].includes(status)
  )
    throw Error('Invalid permit number or status')
  date(r[s.date])
  return { [s.key]: number, [s.date]: r[s.date], [s.status]: status }
}
function exact(a, b) {
  return (
    !!a &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(b).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
  )
}
function check(records, s) {
  if (!Array.isArray(records) || records.length !== 1) throw Error('Expected a unique permit')
  const r = records[0]
  listing(r, s)
  if (
    typeof r[s.parcel] !== 'string' ||
    !/^(?!000-000-000)\d{3}-\d{3}-\d{3}$/.test(r[s.parcel]) ||
    !r[s.type]
  )
    throw invalidSourceRecord;
  if (s === series[1] && r.status === 'Withdrawn') throw Error('Withdrawn rebuilding record')
  return r
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function site(r, s) {
  if (s === series[0])
    return {
      ...street(r.address, null),
      city_name: null,
      county_name: 'Sonoma',
      state_code: 'CA',
      country_code: 'US',
      postal_code: null,
      plus_four_postal_code: null,
    }
  const m = /^([^,]+), ([A-Z][A-Z '-]+), CA (9\d{4}(?:-\d{4})?)$/.exec(clean(r.situs_address))
  if (!m || invalid.test(m[2])) throw Error('Missing or ambiguous rebuilding situs')
  return {
    ...street(m[1], null),
    city_name: m[2],
    county_name: 'Sonoma',
    state_code: 'CA',
    country_code: 'US',
    postal_code: m[3].slice(0, 5),
    plus_four_postal_code: m[3].slice(6) || null,
  }
}
function classify(r, s) {
  const type = r[s.type],
    desc = clean(r.description || r.permit_description)
  if (/SOLAR/i.test(type) || /ROOF MOUNT SOLAR|SOLAR PV INSTALL/.test(desc)) return 'Solar'
  if (/Grading/i.test(type)) return 'SiteDevelopment'
  if (/Well Permit/i.test(type)) return 'WellPermit'
  if (/Demolition/i.test(type)) return 'Demolition'
  if (/GENERATOR|BATTERY STORAGE|INSTALL ESS/.test(desc)) return 'Electrical'
  if (/MOBILE HOME/.test(desc)) return 'MobileHomeRV'
  if (/\bSFD\b/.test(desc) || ['Single Family Home', 'Accessory Dwelling Unit'].includes(r.category))
    return 'ResidentialConstruction'
  if (/\bCOMMERCIAL\b/.test(desc)) return 'CommercialConstruction'
  if (/^Building Permit/.test(type)) return 'GeneralBuilding'
  throw Error('Unsupported permit classification')
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    s = series.find((s) => s.url === req?.url)
  if (!s || captures.length !== 1 || captures[0].name !== 'permit' || req.method !== 'GET')
    throw invalidSourceRecord;
  const r = check(JSON.parse(await readCapture('permit')), s),
    number = r[s.key]
  if (!exact(req.multiValueQueryString, { [s.key]: [number] })) throw Error('Permit number conflict')
  const record = {
    permit_number: number,
    improvement_type: classify(r, s),
    improvement_status: r[s.status] === 'Finaled' ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  const rebuilding = s === series[1]
  if (rebuilding) {
    record.is_disaster_recovery = true
    if (/Replacement/i.test(r.permit_description)) record.improvement_action = 'Replacement'
  } else {
    record.permit_issue_date = date(r.issued)
    if (r.started) {
      record.application_received_date = date(r.started)
      if (record.application_received_date > record.permit_issue_date)
        throw invalidSourceRecord;
    }
    if (r.totfee != null) {
      if (!/^\d+(?:\.\d{1,2})?$/.test(r.totfee)) throw Error('Invalid permit fees')
      record.fee = Number(r.totfee)
    }
    if (/\bREPAIR\b/i.test(r.description)) record.improvement_action = 'Repair'
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('normalized_address', site(r, s))
  await emit('parcel', { parcel_identifier: r[s.parcel] })
  await emit('property_improvement', record)
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (rebuilding && r.first_inspection_date) {
    const completed_date = date(r.first_inspection_date)
    if (completed_date < date(r.date_opened)) throw invalidSourceRecord;
    await emit('inspection', { permit_number: number, completed_date })
    await link('property_improvement_has_inspection', 'property_improvement', 'inspection')
  }
  if (rebuilding && /^[1-9]\d*$/.test(r.buildings)) {
    const structure = Object.fromEntries(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
        .split(' ')
        .map((k) => [k, null]),
    )
    structure.number_of_buildings = Number(r.buildings)
    await emit('structure', structure)
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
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
