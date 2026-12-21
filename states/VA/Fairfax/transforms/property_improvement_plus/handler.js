const root = 'https://plus.fairfaxcounty.gov/CitizenAccess/Report/'
const args = {
  module: ['Building'],
  reportID: ['814'],
  reportType: ['LINK_REPORT_LIST'],
}
function iso(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function date(s) {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) throw Error('Invalid PLUS date')
  return iso(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function parse(text) {
  const csv = text.replace(/^\uFEFF/, '')
  const rows = []
  let field = '',
    row = [],
    quoted = false
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(field)
      field = ''
      if (c !== ',') {
        if (row.length > 1 || row[0]) rows.push(row)
        row = []
        if (c === '\r' && csv[i + 1] === '\n') i++
      }
    } else field += c
  }
  if (quoted) throw Error('Incomplete CSV')
  if (field || row.length) rows.push([...row, field])
  const header = rows.shift()
  if (
    header?.join() !==
    'Record_ID,Record_Type,Current_Status,Current_Status_Date,Submitted_Date,Issue_Date,Project_Name,Job_Type,Job_Description,Full_Address,Owner,Owner_Address,Applicant_Name,Applicant_Address,Contractor,Contractor_Address,District,Parcel_Number'
  )
    throw Error('Unexpected Building Records Issued report')
  return rows.map((fields) => {
    if (fields.length !== header.length) throw Error('Invalid PLUS row')
    return Object.fromEntries(fields.map((v, i) => [header[i], v.trim()]))
  })
}
function site(row) {
  if (
    !/^(?:BRADDOCK|DRANESVILLE|FRANCONIA|HUNTER MILL|MASON|MOUNT VERNON|PROVIDENCE|SPRINGFIELD|SULLY|LEE)$/.test(
      row.District.toUpperCase(),
    )
  )
    throw invalidSourceRecord;
  const address = row.Full_Address.toUpperCase().trim().replace(/\s+/g, ' ')
  const m = address.match(
    /^([^,]+), ([A-Z '-]+), VA(?: (\d{5})(?:-(\d{4}))?)?$/,
  )
  if (
    !m ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:NONE|UNKNOWN|UNK|UNDEFINED|UNNAMED|UNDETERMINED|NOT AVAILABLE|UNAVAILABLE|NULL|TBD|MULTIPLE|UNASSIGNED|VARIOUS|NO ADDRESS|VACANT|NOT ASSIGNED|PO BOX|CITY OF)\b/.test(
      address,
    ) ||
    m[2].endsWith(' CITY') ||
    (m[3] && !/^(?:20|22)/.test(m[3]))
  )
    throw invalidSourceRecord;
  const parts = m[1].split(' ')
  const number = parts.shift()
  let unit = null
  if (/^(?:APT|UNIT|STE|SUITE|#)$/.test(parts.at(-2))) {
    unit = parts.pop().replace(/^#/, '')
    parts.pop()
  } else if (parts.at(-1)?.startsWith('#')) unit = parts.pop().slice(1)
  const dir = (s) => /^(?:[NS][EW]?|[EW])$/.test(s)
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const raw = parts.pop()
  const suffix =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((s) => s.toUpperCase() === raw)
  const pre = parts.length > 1 && dir(parts[0]) ? parts.shift() : null
  const street = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|LOT|BLDG)\b/.test(street) ||
    /\b(?:ST|AVE|LN|PL|DR|CT|RD|BLVD|CIR) \d+\b/.test(street) ||
    (unit !== null &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'VA',
    county_name: 'Fairfax',
    city_name: m[2],
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    postal_code: m[3] || null,
    plus_four_postal_code: m[4] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [capture] = input.captures.captures
  const id = input.captures.request_identifier
  const req = capture?.request
  if (
    input.captures.captures.length !== 1 ||
    capture.name !== 'issued' ||
    req.url !== root + 'ShowReport.aspx' ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString).length !== 3 ||
    Object.keys(args).some(
      (k) =>
        JSON.stringify(req.multiValueQueryString[k]) !==
        JSON.stringify(args[k]),
    ) ||
    !/^BLDR-\d{4}-\d+$/.test(id)
  )
    throw invalidSourceRecord;
  const rows = parse(await readCapture('issued')).filter(
    (r) => r.Record_ID === id,
  )
  if (rows.length !== 1 || rows[0].Record_Type !== 'Residential New')
    throw invalidSourceRecord;
  const [r] = rows
  const issue = date(r.Issue_Date)
  const submitted = r.Submitted_Date ? date(r.Submitted_Date) : null
  if (
    issue < '2020-01-01' ||
    (submitted && submitted <= '1900-01-01') ||
    (submitted && submitted > issue) ||
    (r.Current_Status_Date && date(r.Current_Status_Date) < issue)
  )
    throw invalidSourceRecord;
  const status = {
    Issued: 'Permitted',
    'Issued - Amendment Pending': 'Permitted',
    Cancelled: 'Cancelled',
    Void: 'Cancelled',
    'On Hold': 'OnHold',
    Closed: null,
    Expired: null,
  }
  if (!Object.hasOwn(status, r.Current_Status))
    throw Error('Unknown PLUS status')
  const improvement = {
    permit_number: r.Record_ID,
    permit_issue_date: issue,
    application_received_date: submitted,
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    improvement_status: status[r.Current_Status],
    completion_date: null,
    contractor_type: null,
  }
  if (r.Current_Status === 'Closed' && r.Current_Status_Date)
    improvement.permit_close_date = date(r.Current_Status_Date)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.issued,
  )
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('property_improvement', improvement)
  await emit('normalized_address', site(r))
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  if (r.Parcel_Number) {
    if (
      !/^\d{4} [A-Z0-9 -]{3,24}[A-Z0-9]$/.test(r.Parcel_Number) ||
      r.Parcel_Number.startsWith('0000')
    )
      throw Error('Ambiguous PLUS parcel')
    await emit('parcel', { parcel_identifier: r.Parcel_Number })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
  }
  const company = r.Contractor.replace(/\s+/g, ' ')
  // Preserve the report's complete contractor string only for a single identifiable company.
  const markers = company.match(
    /\b(?:L\.?L\.?C|INC|CORP|CORPORATION|LTD|LLP|INCORPORATED)\b/gi,
  )
  if (
    markers?.length === 1 &&
    !/[;|/]|\b(?:DBA|C[ /]O|ATTN)\b/i.test(company) &&
    !/(?:LLC|INC|CORP)\.? +(?:AND|&|\d+)\b/i.test(company)
  ) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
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
