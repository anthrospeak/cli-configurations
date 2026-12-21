import { load } from 'cheerio'
const base = 'https://www.palmcoast.gov/building/'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function valid(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  )
}
function date(s) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(s)
  const d = m && [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (!valid(d)) throw Error('Invalid permit date')
  return d
}
function parse(csv) {
  const [header, ...lines] = csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/)
  if (
    header !==
    'Permit Number,Address,Permit Type,Status,Date Issued,Applicant Name,Applicant Type,Owner,Job Value,Parcel Number,DBA'
  )
    throw invalidSourceRecord;
  return [...new Set(lines)].map((line) => {
    if (!/^"(?:[^"]|"")*"(?:,"(?:[^"]|"")*"){10}$/.test(line))
      throw Error('Malformed permit export')
    const [id, address, type, status, issued, applicant, role, owner, value, parcel, dba] =
      Array.from(line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g), (m) =>
        clean(m[1].replaceAll('""', '"')),
      )
    if (!/^\d{10}$/.test(id)) throw invalidSourceRecord;
    return {
      id,
      address,
      type,
      status,
      issued: date(issued),
      applicant,
      role,
      owner,
      value,
      parcel,
      dba,
    }
  })
}
const byNumber = (id) => 'SearchType=PermitByPermitNumber&PermitNumber=' + id
function one(csv) {
  const rows = parse(csv)
  if (rows.length !== 1) throw invalidSourceRecord;
  return rows[0]
}
function siteAddress(text) {
  const m = upper(text).match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
  )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE|PLACEHOLDER|UNK|UNKNOWN|NO SITE|NO SITUS|ADDRESS|TBA|TBD|NO NAME|UNNAMED|UNASSIGNED|NONE|NA|MISSING|TEST|VACANT|REDACTED|CONFIDENTIAL|WITHHELD|EXEMPT|MULTIPLE|NULL|NO ADDRESS|NOT ASSIGNED|ADDRESS PENDING|NOT AVAILABLE|PRIVATE|NO STREET|UNAVAILABLE|XXX|UNDETERMINED|MASKED|INVALID|PO BOX|PENDING|NOT PROVIDED|NOT APPLICABLE|UNLISTED|NO SITUS)\b/.test(
      m[3],
    ) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /^(?:0+|UNKNOWN|NONE|TBD|NA|NULL|UNASSIGNED|EXEMPT)$/.test(m[6] || '') ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) \d/.test(m[3])
  )
    throw invalidSourceRecord;
  // The permit publishes only a street line. Neither the owner nor the city issuing the permit establishes a postal city.
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    state_code: 'FL',
    county_name: 'Flagler',
    country_code: 'US',
  }
}
function inspect(html, r) {
  const $ = load(html)
  if ($('main h1').length !== 1 || clean($('main h1').text()) !== 'Permit #' + r.id)
    throw invalidSourceRecord;
  function card(title) {
    const headers = $('main .card-header').filter((_, el) => clean($(el).text()) === title)
    if (headers.length > 1) throw Error('Duplicate ' + title)
    return headers.next('.card-body')
  }
  function fields(name) {
    const data = new Map()
    card(name)
      .find('span.d-block')
      .each((_, el) => {
        const k = clean($(el).text()),
          v = clean($(el).parent().clone().find('span.d-block').remove().end().text())
        if (data.has(k)) throw Error('Duplicate ' + k)
        data.set(k, v)
      })
    return (k) => data.get(k) || ''
  }
  const get = fields('Permit Details'),
    cn = fields('Contractor')
  const site = siteAddress(r.address),
    detailSite = siteAddress(get('Address'))
  if (
    (r.parcel &&
      (!/^\d\d-\d\d-\d\d-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(r.parcel) ||
        /^00-00-00/.test(r.parcel))) ||
    get('Parcel Number') !== r.parcel ||
    date(get('Date Issued')) !== r.issued ||
    get('Status') !== r.status ||
    !get('Type').endsWith(' - ' + r.type) ||
    !r.type ||
    (detailSite.unit_identifier && detailSite.unit_identifier !== site.unit_identifier) ||
    Object.keys(site).some((k) => k !== 'unit_identifier' && site[k] !== detailSite[k]) ||
    (r.dba && upper(cn('DBA')) !== upper(r.dba)) ||
    (cn('Name') && r.role === 'CN' && upper(cn('Name')) !== upper(r.applicant))
  )
    throw invalidSourceRecord;
  const job = upper(get('Job Description'))
  const described = /^(?:UNIT|SUITE|APT|STE) #?([A-Z0-9-]+)\b/.exec(job)?.[1]
  if (described && described !== site.unit_identifier) throw invalidSourceRecord;
  function table(name, header) {
    const body = card(name)
    if (!body.length) return []
    if (
      body
        .find('th')
        .map((_, e) => clean($(e).text()))
        .get()
        .join('|') !== header
    )
      throw Error('Unexpected ' + name)
    const rows = []
    body.find('tbody tr').each((_, el) => {
      const cells = $(el)
        .find('td')
        .map((_, e) => clean($(e).text()))
        .get()
      if (cells.length !== header.split('|').length) throw Error('Incomplete ' + name)
      rows.push(cells)
    })
    return rows
  }
  const inspections = table('Inspection History', 'Type|Request Date|Inspector|Result|Notes')
  const payments = table('Payment History', 'Description|Date Paid|Amount Due|Amount Paid')
  let cents = 0
  for (const [label, , amount] of payments) {
    if (!label || /TOTAL|REFUND|CREDIT/i.test(label) || !/^[$¤]?\d[\d,]*\.\d\d$/.test(amount)) {
      cents = null
      break
    }
    cents += Number(amount.replace(/[$¤,.]/g, ''))
  }
  return {
    site,
    job,
    cn,
    inspections,
    fee: payments.length && cents !== null ? cents / 100 : undefined,
  }
}
function category(t) {
  if (/^(?:COMMERCIAL )?MECHANICAL/.test(t)) return 'MechanicalHVAC'
  if (/^(?:COMMERCIAL )?ELECTRIC/.test(t)) return 'Electrical'
  if (/^(?:COMMERCIAL )?PLUMBING|^WATER HEATER/.test(t)) return 'Plumbing'
  if (/^(?:RE)?ROOF/.test(t)) return 'Roofing'
  if (/^FENCE/.test(t)) return 'Fencing'
  if (/^SHED|^TENT|^FOUNDATION STABILIZATION|^BUILDING INTERIOR/.test(t)) return 'GeneralBuilding'
  if (/^WINDOWS|^GARAGE DOOR/.test(t)) return 'ExteriorOpeningsAndFinishes'
  if (/^SOLAR/.test(t)) return 'Solar'
  if (/^TREE REMOVAL/.test(t)) return 'VegetationRemoval'
  if (/^DRIVEWAY/.test(t)) return 'DrivewayPermit'
  if (/^POOL$|^SPA$/.test(t)) return 'PoolSpaInstallation'
  if (/^BUILDING RESIDENTIAL|^TOWNHOUSE/.test(t)) return 'ResidentialConstruction'
  if (/FIRE ALARM|FIRE SPRINKLER/.test(t)) return 'FireProtectionSystem'
  if (/^COMMERCIAL (?:ACCESSORY STRUCTURE|INTERIOR)|^BUILDING COMMERCIAL/.test(t))
    return 'CommercialConstruction'
  return null
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const r = one(await readCapture('permit'))
  const [exported, detail] = caps.map((c) => c.request)
  if (
    caps.length !== 2 ||
    caps[0].name !== 'permit' ||
    caps[1].name !== 'detail' ||
    input.captures.request_identifier !== r.id ||
    input.captures.sourceUrl !== base + 'exportpermits' ||
    exported.method !== 'POST' ||
    exported.url !== input.captures.sourceUrl ||
    exported.body !== byNumber(r.id) ||
    Object.keys(exported).sort().join() !== 'body,headers,method,url' ||
    Object.keys(exported.headers).join() !== 'content-type' ||
    exported.headers['content-type'] !== 'application/x-www-form-urlencoded' ||
    Object.keys(detail).sort().join() !== 'method,url' ||
    detail.url !== base + 'details/' + r.id ||
    detail.method !== 'GET'
  )
    throw invalidSourceRecord;
  const { site, job, cn, inspections, fee } = inspect(await readCapture('detail'), r)
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  for (const c of caps) {
    const name = 'source_http_request_' + c.name
    await writeJson(name, c.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[c.name])
  }
  async function emit(type, data, name = type, sources = ['detail']) {
    await writeJson(name, data)
    for (const source of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  const both = ['permit', 'detail']
  await emit('normalized_address', site, 'normalized_address', ['permit'])
  if (r.parcel) await emit('parcel', { parcel_identifier: r.parcel }, 'parcel', both)
  const license = cn('State License'),
    klass = upper(cn('Class'))
  const action =
    /^REROOF|REPLACEMENT/.test(r.type) ||
    /\b(?:CHANGE[- ]?OUT|REPLACE(?:MENT)?|RE-?ROOF)\b/.test(job)
      ? 'Replacement'
      : /TREE REMOVAL/.test(r.type)
        ? 'Remove'
        : /\bREPAIR\b/.test(job)
          ? 'Repair'
          : /ALTERATION/.test(r.type)
            ? 'Alteration'
            : /\bNEW (?:HOME|CONSTRUCTION|SINGLE FAMILY|FENCE|POOL)\b/.test(job)
              ? 'New'
              : undefined
  const stem = 'property_improvement'
  await emit(
    stem,
    {
      permit_number: r.id,
      permit_issue_date: r.issued,
      improvement_type: category(r.type),
      improvement_status:
        {
          FINAL: 'Completed',
          COED: 'Completed',
          ISSUED: 'Permitted',
          INSPECT: 'InProgress',
          VOID: 'Cancelled',
          SUSPEND: 'OnHold',
        }[r.status] || null,
      completion_date: null,
      improvement_action: action,
      fee,
      contractor_type: /GENERAL CONTRACTOR/.test(klass)
        ? 'GeneralContractor'
        : /ROOFING|AIR CONDITIONING|ELECTRICAL|PLUMBING/.test(klass)
          ? 'Specialist'
          : null,
    },
    stem,
    both,
  )
  if (r.parcel) await link('parcel_has_property_improvement', 'parcel', stem)
  await link('property_improvement_has_address', stem, 'normalized_address')
  await emit('file', {
    name: 'Palm Coast permit ' + r.id + ' ' + r.type + ' ' + r.status,
    original_url: detail.url,
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', stem, 'file')
  for (const [i, [, requested, , result]] of inspections.entries()) {
    const name = 'inspection_' + (i + 1)
    const status = {
      'FINAL APPROVED': 'Passed',
      APPROVED: 'Passed',
      PASSED: 'Passed',
      FAILED: 'Failed',
      DISAPPROVED: 'Failed',
      PENDING: 'Pending',
      CANCELLED: 'Cancelled',
      SCHEDULED: 'Scheduled',
    }[upper(result)]
    if (!requested && !status) throw Error('Inspection lacks supported fields')
    await emit(
      'inspection',
      {
        permit_number: r.id,
        requested_date: requested ? date(requested) : undefined,
        inspection_status: status,
      },
      name,
    )
    await link('property_improvement_has_inspection', stem, name)
    await link('inspection_has_file', name, 'file')
  }
  if (cn('DBA') && !/^(?:N\/?A|UNKNOWN|NONE|OWNER|REDACTED|EXEMPT|-|0+)$/i.test(cn('DBA'))) {
    await emit('company', { name: cn('DBA'), sunbiz_document_number: null })
    await link('property_improvement_has_contractor', stem, 'company')
    if (/^[A-Z]+\d{4,}$/.test(license)) {
      await emit('license', {
        license_identifier: license,
        license_expiration_date: cn('State Exp.') ? date(cn('State Exp.')) : undefined,
        license_authority_level_type: 'PublicState',
      })
      await link('contractor_has_license', 'company', 'license')
    }
    const person = /^([A-Z]{2,})(?: ([A-Z]+))? ([A-Z]{2,})$/.exec(upper(cn('Name')))
    if (
      person &&
      !/\b(?:INC|LLC|CORP|JR|SR|III|UNKNOWN|REDACTED|COMPANY|EXEMPT)\b/.test(person[0])
    ) {
      const title = (x) => x[0] + x.slice(1).toLowerCase()
      await emit('person', {
        first_name: title(person[1]),
        middle_name: person[2] ? title(person[2]) : null,
        last_name: title(person[3]),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
      await link('contractor_has_person', 'company', 'person')
    }
    const phone = cn('Phone').replace(/\D/g, '')
    const contacts = [
      ...new Set(
        cn('Email')
          .split(/[;,]/)
          .map(clean)
          .filter((x) => /^[^@\s]+@[^@\s]+\.[a-z]+$/i.test(x)),
      ),
    ].map((email_address) => ({ email_address, phone_number: null }))
    if (/^[2-9]\d{9}$/.test(phone))
      contacts.push({ email_address: null, phone_number: '+1' + phone })
    for (const [i, value] of contacts.entries()) {
      const key = 'communication_' + (i + 1)
      await emit('communication', value, key)
      await link('company_has_communication', 'company', key)
    }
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
