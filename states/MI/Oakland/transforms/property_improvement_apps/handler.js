import { load } from 'cheerio'
const url = 'https://apps.troymi.gov/PermitsIssued/Results'
const size = 25
const numberPattern = /^P[A-Z0-9]+-\d+$/
function day(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) || !Number.isFinite(Date.parse(s)) ||
      new Date(s).toISOString().slice(0, 10) !== s) throw invalidSourceRecord;
  return s
}
const next = d => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)
const local = d => [d.slice(5, 7), d.slice(8), d.slice(0, 4)].join('/')
function query(d, page) {
  // The server compares timestamps. A same-day end date stops at midnight.
  return {
    PageNumber: [String(page)],
    'DateIssuedWhereClause.StartDate': [local(d)],
    'DateIssuedWhereClause.EndDate': [local(next(d))],
  }
}
function issued(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text)
  if (!m) throw Error('Missing issue date')
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1
  return day([m[3], String(month).padStart(2, '0'), m[2].padStart(2, '0')].join('-'))
}
function parse(data, load, d, seen) {
  const html = data?.data?.table
  if (data?.success !== true || typeof html !== 'string' || !/<\/table>\s*<p id="Pagination">[\s\S]*<\/p>\s*$/.test(html))
    throw invalidSourceRecord;
  const $ = load(html)
  const cells = (row, tag) => $(row).find(tag).toArray().map(c => $(c).text().trim().replace(/\s+/g, ' '))
  const rows = $('table tr').toArray()
  if ($('table').length !== 1 || !rows.length || rows.length > size + 1 ||
      cells(rows.shift(), 'th').join('|') !== 'Permit Type|Permit Number|Date Issued|Address|Applicant|Applicant Address|Applicant City State Zip|Parcel #|Lot|Subdivision|Work Description|Value')
    throw invalidSourceRecord;
  const records = []
  for (const row of rows) {
    const fields = cells(row, 'td')
    const [type, number, date, street, , , , parcel, , subdivision, work] = fields
    if (fields.length !== 12 || !type || !numberPattern.test(number) || seen.has(number))
      throw Error('Missing or duplicate Troy permit')
    seen.add(number)
    const stamp = issued(date)
    if (stamp === d) records.push({ type, number, date: stamp, street, parcel, subdivision, work })
    else if (stamp !== next(d)) throw Error('Permit outside query window')
  }
  return { records, count: rows.length }
}

function site(line) {
  const s = line.toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z' -]+?)(?: (?:UNIT |SUITE |APT |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(s)
  if (!m || /\b(?:UNK|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDEFINED|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO STREET|TBD|TBA|NULL|NONE|NA|VACANT|PENDING|UNNAMED|PLACEHOLDER|ADDRESS|SITUS|TEST|MULTIPLE|VARIOUS|REDACTED|WITHHELD|P ?O BOX)\b/.test(s) ||
      /\b(?:BLDG|LOT|UNIT|APT|STE|SUITE|FLOOR|RM|BOX)\b/.test(m[2]) || /^0+$/.test(m[3]))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && 'Dr Rd Ave St Blvd Ct Pl Pkwy Ln Cir Trl Way Ter Hwy'.split(' ')
    .find(t => t.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (!/[A-Z]/.test(parts.join(' ')) || parts.some(p => dir.test(p))) throw Error('Ambiguous Troy street')
  // Applicant city/state/ZIP belong to the applicant. Troy omits site locality and often the suffix.
  return {
    street_number: m[1], street_name: parts.join(' '), street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix || null, unit_identifier: m[3] || null,
    city_name: null, state_code: 'MI', county_name: 'Oakland', country_code: 'US',
    postal_code: null, plus_four_postal_code: null, route_number: null,
  }
}
function check(row) {
  if (!row) throw invalidSourceRecord;
  const pin = /^88-(\d{2})-(\d{2})-(\d{3})-(\d{3})$/.exec(row.parcel)
  if (!pin || /^0+$/.test(pin.slice(1).join(''))) throw invalidSourceRecord;
  return { parcel: pin.slice(1).join(''), address: site(row.street) }
}

function improvement({ type, number, date, work }) {
  const t = type.toUpperCase()
  const desc = work.toUpperCase()
  const kind =
    /ROOF/.test(t) ? 'Roofing' :
    /WINDOW|SIDING/.test(t) ? 'ExteriorOpeningsAndFinishes' :
    /WRECK|DEMOLITION/.test(t) ? 'Demolition' :
    /FENCE/.test(t) ? 'Fencing' :
    /POOL|SPA\b/.test(t) ? 'PoolSpaInstallation' :
    /ELECTRICAL/.test(t) ? 'Electrical' :
    /PLUMBING|SEWER/.test(t) ? 'Plumbing' :
    /MECHANICAL/.test(t) ? (/GAS WATER HEATER/.test(desc) ? 'GasInstallation' : 'MechanicalHVAC') :
    /FIRE.*(?:ALARM|SPRINKLER|SUPPRESSION)/.test(t) ? 'FireProtectionSystem' :
    /ADD\/ALTER/.test(t) && /\bADDITION\b/.test(desc) ? 'BuildingAddition' :
    /^RES[., ]/.test(t) ? 'ResidentialConstruction' :
    /^COMMERCIAL/.test(t) ? 'CommercialConstruction' : null
  const action =
    kind === 'Demolition' ? 'Remove' :
    kind === 'BuildingAddition' ? 'Addition' :
    /\b(?:REPLAC(?:E|ING|EMENT)|RE-?ROOF)\b/.test(desc) ? 'Replacement' :
    /\bREPAIR(?:S|ING)?\b/.test(desc) ? 'Repair' :
    /\b(?:REMODEL(?:ING)?|RENOVATION|ALTERATION)\b/.test(desc) ? 'Alteration' :
    /\bNEW\b/.test(t) ? 'New' : null
  return {
    permit_number: number, permit_issue_date: date, improvement_status: 'Permitted',
    improvement_type: kind, improvement_action: action, completion_date: null, contractor_type: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const { captures, request_identifier: number } = input.captures
  const raw = captures[0]?.request?.multiValueQueryString?.['DateIssuedWhereClause.StartDate']?.[0]
  const date = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
  if (!date || typeof number !== 'string' || !numberPattern.test(number)) throw invalidSourceRecord;
  const d = day([date[3], date[1], date[2]].join('-'))
  const seen = new Set()
  let selected, source, seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  for (let i = 0; i < captures.length; i++) {
    const name = 'page' + (i + 1)
    const c = captures.find(c => c.name === name)
    const q = c?.request?.multiValueQueryString
    const expected = query(d, i + 1)
    if (!q || c.request.url !== url || c.request.method !== 'GET' || Object.keys(q).length !== 3 ||
        Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
      throw Error('Unexpected Troy report request')
    const { records, count } = parse(JSON.parse(await readCapture(name)), load, d, seen)
    if ((count < size) !== (i === captures.length - 1)) throw invalidSourceRecord;
    const key = 'source_http_request_' + name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    const row = records.find(r => r.number === number)
    if (row) {
      selected = row
      source = key
    }
  }
  const { address, parcel } = check(selected)
  if ([input.parcel?.parcel_identifier, input.parcel_id].some(v => v != null && v !== parcel))
    throw invalidSourceRecord;
  async function save(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, source)
  }
  const property = { parcel_identifier: parcel, property_type: 'LandParcel', property_legal_description_text: null }
  if (selected.subdivision && !/^(?:ACREAGE|NONE|N\/A|UNKNOWN|0|-+)$/i.test(selected.subdivision))
    property.subdivision = selected.subdivision
  await save('property', property)
  await save('parcel', { parcel_identifier: parcel })
  await save('normalized_address', address)
  await save('property_improvement', improvement(selected))
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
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
