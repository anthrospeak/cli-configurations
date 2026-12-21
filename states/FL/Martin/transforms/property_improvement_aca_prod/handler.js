const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/MARTINCO/Export2CSV.ashx'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function parse(text) {
  const rows = []
  let row = [],
    field = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim())
      field = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    } else field += c
  }
  if (quoted) throw Error('Truncated Accela CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (
    rows.shift()?.join('|') !==
    'Application Date|Record Number|Record Type|Address|Status|Project Name|Description|Expiration Date|Kiva Hist T #|'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, address, status, project, description] = fields
    const date = stamp.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      fields.length !== 10 ||
      !number ||
      !type ||
      !validDate(date) ||
      (day && date !== day) ||
      seen.has(number)
    )
      throw invalidSourceRecord;
    seen.add(number)
    day = date
    return { date, number, type, description, project, address, status }
  })
}
function address(street, city, postal, state = 'FL', site = true) {
  const line = clean(street).toUpperCase()
  city = clean(city).toUpperCase()
  const a =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ALY|AVE|BLVD|BND|BR|CIR|CRES|CSWY|CT|CTR|CV|DR|FRK|HOLW|HWY|ISLE|KNL|KNLS|LN|LOOP|MEWS|OVAL|PARK|PASS|PATH|PIKE|PKWY|PL|PLZ|PT|RD|RUN|SQ|ST|TER|TRCE|TRL|VLG|VW|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  const z = postal && /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !a ||
    !/[A-Z]/.test(a[3]) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    [a[3], city, a[6]].some(
      (v) =>
        v &&
        /^(?:X+|0+|NA|TBD|NONE|NULL|UNK|NO ADDRESS|NO NAME|PRIVATE)$|\b(?:CONFIDENTIAL|EXEMPT|VACANT|REDACTED|UNASSIGNED|UNKNOWN|UNNAMED|WITHHELD|NOT ASSIGNED|UNIT|APT|STE|SUITE)\b/.test(
          v,
        ),
    ) ||
    (postal && (!z || /^0+$/.test(z[1]) || (site && !/^3[234]/.test(z[1]))))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: site ? 'Martin' : undefined,
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: a[3],
    street_suffix_type: a[4][0] + a[4].slice(1).toLowerCase(),
    street_post_directional_text: a[5] || null,
    unit_identifier: a[6] || null,
    city_name: city,
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const pattern = /^(?:BLD|BAC|BSHU|BROOF|BELE|BPLM|BPL|BACC|BRR|BFEN|BGEN|BGAS|BSFR|BSPW|BPE|BGL)\d{10}$/
const statuses = {
  DONE: 'Completed',
  Issued: 'Permitted',
  'Closed-Certificate Issued': 'Completed',
  'Closed-Finaled': 'Completed',
  'Closed-Final Inspection': 'Completed',
}
function eligible(row) {
  return (
    pattern.test(row.number) &&
    Object.hasOwn(statuses, row.status) &&
    !/(revision|extension|renewal|review only|amendment)/i.test(row.type)
  )
}
function site(row) {
  const parts = /^(.+?),\s*([A-Z '\-]+) FL (\d{5}(?:-\d{4})?)$/.exec(clean(row.address).toUpperCase())
  if (!parts) throw Error('Unclear permit address')
  // In the public CSV a unit can occupy its own comma-separated field
  // within the quoted street address, before the city.
  const street = parts[1].replace(/, ([A-Z0-9]+(?:-[A-Z0-9]+)?)$/, ' UNIT $1')
  const a = address(street, parts[2], parts[3])
  for (const m of (row.project + ' ' + row.description).matchAll(
    /\b(?:UNIT|APT|SUITE|STE)\s*#?\s*(\d+[A-Z]?|[A-Z])\b/gi,
  ))
    if (m[1].toUpperCase() !== a.unit_identifier) throw Error('Unconfirmed permit unit')
  return a
}
function improvement(row) {
  const { type, project, description } = row
  let kind
  if (/Roof/i.test(type)) kind = 'Roofing'
  else if (/Hot Water Tank|Water Heater/i.test(type)) kind = 'Plumbing'
  else if (/Shutter/i.test(type)) kind = 'ShutterAwning'
  else if (/Solar/i.test(type)) kind = 'Solar'
  else if (/Gas Line/i.test(type)) kind = 'GasInstallation'
  else if (/Generator/i.test(type)) kind = null
  else if (/Mechanical|Heating|A\/C|HVAC|Air Condition/i.test(type)) kind = 'MechanicalHVAC'
  else if (/Electrical/.test(type)) kind = 'Electrical'
  else if (/Plumbing/.test(type)) kind = /\bgas\b/i.test(project) ? 'GasInstallation' : 'Plumbing'
  else if (/Fence/.test(type)) kind = 'Fencing'
  else if (/Demolition/.test(type)) kind = 'Demolition'
  else if (/Mobile Home/.test(type)) kind = 'MobileHomeRV'
  else if (/Door|Window/i.test(type + ' ' + project + ' ' + description) || /\bsoffit\b/i.test(description))
    kind = 'ExteriorOpeningsAndFinishes'
  else if (/Pool Enclosure/.test(project)) kind = 'ScreenEnclosure'
  else if (/Addition/.test(type)) kind = 'BuildingAddition'
  else if (/New Residential|Single Family Residence/.test(type)) kind = 'ResidentialConstruction'
  else if (/Driveway/i.test(type)) kind = 'DrivewayPermit'
  else kind = null
  const work = type + ' ' + project + ' ' + description
  let action = null
  if (/\breplacement permit\b/i.test(work)) action = null
  else if (/\b(replac(?:e|ing|ement)|re-?pipe|re-?roof|change[ -]?out)\b/i.test(work)) action = 'Replacement'
  else if (/Alteration|Remodel/i.test(type)) action = 'Alteration'
  else if (kind === 'Demolition') action = 'Remove'
  else if (kind === 'BuildingAddition') action = 'Addition'
  else if (/\brepair\b/i.test(work)) action = 'Repair'
  else if (
    /\bnew\b/i.test(type) ||
    /\b(?:install(?:ation of)? (?:a )?new|new construction)\b/i.test(description)
  )
    action = 'New'
  const provider = /\bprivate provider\b/i.test(description) && !/\b(?:no|not|without)\b/i.test(description)
  return {
    private_provider_plan_review: provider && /\bplan review\b/i.test(description) ? true : undefined,
    private_provider_inspections: provider && /\binspections?\b/i.test(description) ? true : undefined,
    permit_number: row.number,
    application_received_date: row.date,
    improvement_status: statuses[row.status],
    improvement_type: kind,
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.url !== exportUrl ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString ?? {}).join() !== 'flag' ||
    req.multiValueQueryString.flag?.length !== 1 ||
    !/^\d{2,4}$/.test(req.multiValueQueryString.flag[0])
  )
    throw invalidSourceRecord;
  const row = parse(await readCapture('permit')).find((r) => r.number === input.captures.request_identifier)
  if (!row || !eligible(row)) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  for (const [name, value] of Object.entries({
    normalized_address: site(row),
    property_improvement: improvement(row),
    file: {
      name: 'Martin County Accela building export ' + row.date + ' ' + row.number,
      document_type: 'BuildingPermit',
    },
  })) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
