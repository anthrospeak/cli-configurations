const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
function street(line, city, zip, plus = null) {
  if (!/^[A-Z][A-Z '-]*$/.test(upper(city)) || !/^(?!00000|99999)\d{5}$/.test(zip) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|TBD|NULL|VACANT|UNNAMED|REDACTED|NOT AVAILABLE|UNDETERMINED|UNDEVELOPED|PLACEHOLDER|P\.?O\.? BOX|N\/A)\b/i.test(line + ' ' + city))
    throw invalidSourceRecord;
  const tokens = upper(line).replace(/ #\s*(\w+)$/, ' UNIT $1').split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg Spur'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix) tokens.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (unit && !/^[A-Z0-9-]+$/.test(unit)) || !tokens.length || !/[A-Z]/.test(tokens.join('')) ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|SUITE|BLDG|LOT|AND)$|[#;,/&]/.test(t))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Williamson',
    city_name: upper(city),
    postal_code: zip,
    plus_four_postal_code: plus,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
  }
}

function permitType(r) {
  const description = upper(r.permitdesc || r.comment)
  const code = r.permittypecode
  const actions = { NS: 'New', ADD: 'Addition', REP: 'Repair', DEMO: 'Remove',
    PD: 'Remove', REMOVAL: 'Remove', REM: 'Alteration', ES: 'Alteration', FINOUT: 'Alteration' }
  let improvement_action = actions[code] ?? null
  let improvement_type = { ADD: 'BuildingAddition', DEMO: 'Demolition', PD: 'Demolition',
    REMOVAL: 'Demolition', RELO: 'StructureMove', SEP: 'Plumbing', STR: 'MobileHomeRV',
    NS: 'GeneralBuilding', REM: 'GeneralBuilding', REP: 'GeneralBuilding',
    ES: 'GeneralBuilding', FINOUT: 'GeneralBuilding' }[code] ?? null
  if (/\b(?:POOL|SWIMMING POOL|SPA)\b/.test(description) && code === 'ADD')
    improvement_type = 'PoolSpaInstallation'
  else if (/\b(?:RE-?ROOF|ROOFING|ROOF REPLACEMENT)\b/.test(description))
    improvement_type = 'Roofing'
  else if (/\bREPLACE \d* ?(?:WINDOWS?|DOORS?)\b/.test(description))
    improvement_type = 'ExteriorOpeningsAndFinishes'
  else if (/\b(?:RESIDENTIAL|SINGLE FAMILY|SFR)\b/.test(description) && ['NS','REP','REM'].includes(code))
    improvement_type = 'ResidentialConstruction'
  else if (/\bCOMMERCIAL\b/.test(description) && ['NS','REP','REM'].includes(code))
    improvement_type = 'CommercialConstruction'
  if (/\b(?:REPLACE|REPLACEMENT|RE-?ROOF)\b/.test(description) && ['REM','REP'].includes(code))
    improvement_action = 'Replacement'
  return { improvement_type, improvement_action }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const id = input.captures.request_identifier
  if (captures.length !== 1 || captures[0].name !== 'permit' || !/^\d+$/.test(id) ||
      request?.method !== 'GET' || request.url !== 'https://data.wcad.org/resource/fqhf-gyjx.json' ||
      request.multiValueQueryString?.permitid?.join() !== id)
    throw invalidSourceRecord;
  const rows = JSON.parse(await readCapture('permit'))
  if (!Array.isArray(rows) || !rows.length) throw invalidSourceRecord;
  const r = rows[0]
  const facts = ['permitnumber','quickrefid','issuedate','situsaddress','permittypecode',
    'permittypedescription','permitdesc','comment','issuingagencycode','issuingagencydescription']
  if (rows.some(row => row.permitid !== id || facts.some(k => row[k] !== r[k])) ||
      !/^[RM]\d+$/.test(r.quickrefid) || typeof r.permitnumber !== 'string' ||
      !/[1-9]/.test(r.permitnumber) || !/^\d{4}-\d\d-\d\dT/.test(r.issuedate) ||
      new Date(r.issuedate + 'Z').toISOString().slice(0, 10) !== r.issuedate.slice(0, 10))
    throw invalidSourceRecord;
  if (rows.some(row => row.permitstatuscode !== r.permitstatuscode ||
      row.permitstatusdescription !== r.permitstatusdescription || row.amount !== r.amount ||
      row.percentcomplete !== r.percentcomplete)) throw invalidSourceRecord;
  const site = upper(r.situsaddress).replace(/, (UNIT|APT|STE) #?([A-Z0-9-]+),/, ' $1 $2,')
    .match(/^([^,]+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (!site) throw invalidSourceRecord;
  const address = street(site[1], site[2], site[3], site[4])
  const units = [...upper(r.permitdesc).matchAll(/\b(?:UNIT|SUITE|STE|APT)\s*#?\s*([A-Z0-9-]*\d[A-Z0-9-]*)\b/g)]
  if (units.some(m => m[1] !== address.unit_identifier)) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  const source = 'source_http_request_permit'
  await writeJson(source, request)
  if (input.capture_documents) await link('source_http_request_has_source_document', source, input.capture_documents.permit)
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, source)
  }
  await emit('normalized_address', address)
  await emit('parcel', { parcel_identifier: r.quickrefid })
  // WCAD active/inactive flags describe the appraisal entry. Neither the
  // project completion date nor a permit fee follows from status or amount.
  await emit('property_improvement', {
    ...permitType(r), permit_number: r.permitnumber, permit_issue_date: r.issuedate.slice(0, 10),
    improvement_status: null, completion_date: null, contractor_type: null,
  })
  await emit('file', {
    name: ['WCAD Building Permits', r.issuingagencydescription, r.permitnumber, r.permittypedescription].filter(Boolean).join(' - '),
    original_url: request.url + '?permitid=' + id,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
