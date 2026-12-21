import { load } from 'cheerio'
const base = 'https://landmarkweb.jccal.org/LandmarkWeb/'
const dateOk = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d
const iso = (d) => d.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
function record(text, load) {
  const $ = load(text)
  function values(label) {
    const t = $('td.boldTD').filter((_, el) => $(el).text().trim() === label)
    if (t.length > 1) throw Error('Conflicting Clerk detail for ' + label)
    return (t.next('td').html() || '')
      .split(/<br\s*\/?>/i)
      .map((s) => $('<div>').html(s).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  function one(label) {
    const parts = values(label)
    if (parts.length > 1) throw Error('Ambiguous ' + label)
    return parts[0] || ''
  }
  const ids = [...text.matchAll(/var docId = '(\d+)'/g)]
  const instrument = one('Instrument #'),
    date = iso(one('Record Date').split(' ')[0]),
    kind = one('Doc Type'),
    count = Number(one('# of Pages'))
  if (
    ids.length !== 1 ||
    !/^\d+$/.test(instrument) ||
    !dateOk(date) ||
    kind !== 'MTG OR AMEND OF MTG' ||
    one('Book Type') !== 'LR' ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000
  )
    throw invalidSourceRecord;
  return { id: ids[0][1], instrument, date, kind, count, values, one }
}
const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/[ .-]/g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    STREET: 'ST',
    LANE: 'LN',
    ROAD: 'RD',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  let suffix = names[tokens.at(-1)] || tokens.at(-1)
  if (
    tokens.length > 1 &&
    /^(AVE|CIR|CT|DR|ST|LN|RD|BLVD|PL|PKWY|TRL|HWY|TER|WAY|TRCE|PT|CV|LOOP|PASS|PATH|RDG|RUN|GLN|SQ|BND|GRV|XING)$/.test(
      suffix,
    )
  )
    tokens.pop()
  else suffix = null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|VACANT|TBD|NONE|NULL|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|UNDETERMINED|UNNAMED|UNADDRESSED)\b/.test(
      upper(value),
    ) ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
export const config = { timeoutMs: 300000 }
const compact = (value) => upper(value).replace(/[^A-Z0-9]/g, '')
function one(text, re, label) {
  const matches = [...text.matchAll(re)]
  if (matches.length !== 1) throw Error('Missing or ambiguous ' + label)
  return matches[0]
}
function date(value) {
  const [, month, day, year] = /^([a-z]+) (\d{1,2}), (\d{4})$/i.exec(value) || []
  const m =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(upper(month)) + 1
  const d = year + '-' + String(m).padStart(2, '0') + '-' + String(day).padStart(2, '0')
  if (!dateOk(d)) throw Error('Unreadable note or maturity date')
  return d
}
// Independently reconcile the spelled-out principal and the figure in the Note clause.
function dollars(words) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let total = 0,
    n = 0
  for (const token of upper(words).split(/[ -]+/)) {
    if (small.includes(token)) n += small.indexOf(token)
    else if (tens.includes(token)) n += 10 * tens.indexOf(token)
    else if (token === 'HUNDRED') n *= 100
    else if (token === 'THOUSAND' || token === 'MILLION') {
      total += n * (token === 'THOUSAND' ? 1000 : 1000000)
      n = 0
    } else throw Error('Unreadable principal words')
  }
  return total + n
}
function amount(value) {
  const s = value.replace(/\s/g, '')
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(s)) throw Error('Invalid amount')
  return Number(s.replace(/[$,]/g, ''))
}
function terms(text, detail) {
  if (
    !/\bDoc: MTG\b/i.test(text) ||
    !/\bMORTGAGE\b.{0,240}\bDEFINITIONS\b/.test(text) ||
    !/TRANSFER OF RIGHTS IN THE PROPERTY|BORROWER IRREVOCABLY GRANTS/.test(text) ||
    /credit limit|line of credit|maximum principal|mortgage modification|amendment to mortgage|open.end mortgage|revolving credit|reverse mortgage/i.test(
      text,
    )
  )
    throw invalidSourceRecord;
  const clause = one(
    text,
    /promissory note signed by Borrower and dated ([a-z]+ \d{1,2}, \d{4})\..{0,55}?Borrower owes Lender ([a-z -]+?) AND (NO|\d{1,2})\/[^$]{1,160}?\$\s*([\d,]+(?:\s*\.\s*\d\d)?)(?=\s|\)|）).{0,190}?plus interest\..{0,170}?debt in full not later than ([a-z]+ \d{1,2}, \d{4})/gi,
    'Note and principal',
  )
  const principal = amount(clause[4]),
    note_date = date(clause[1]),
    end_date = date(clause[5])
  const written = dollars(clause[2]) + (upper(clause[3]) === 'NO' ? 0 : Number(clause[3]) / 100)
  if (
    !principal ||
    principal !== written ||
    note_date > detail.date ||
    end_date <= note_date ||
    (text.match(/Borrower owes Lender/gi) || []).length !== 1
  )
    throw invalidSourceRecord;
  for (const p of text.matchAll(/principal (?:sum|amount) of\s*\$([\d,.]*\d)/gi))
    if (amount(p[1]) !== principal) throw invalidSourceRecord;
  const consideration = detail.one('Consideration')
  if (consideration && amount(consideration) > 0 && amount(consideration) !== principal)
    throw invalidSourceRecord;
  const name = one(
    text,
    /"Lender" is (.{2,135}?)(?:\. Lender *is |, (?:an? )?[A-Za-z]+ limited liability company)/gi,
    'lender',
  )[1]
  const alias = (s) => compact(s.replace(/COMPANY,? LIMITED PARTNERSHIP/i, 'CO LTD'))
  // The index sometimes puts the trade name on the line following DBA.
  const grantees = detail.values('Grantee')
  if (
    !grantees.some(
      (g, i) =>
        alias(/\bDBA$/i.test(g) && grantees[i + 1] ? g + ' ' + grantees[i + 1] : g) === alias(name),
    )
  )
    throw Error('Lender differs from recording')
  const mins = [...text.matchAll(/\b(?:MIN|MERS Number)\s*:?\s*([\d-]{18,20})\b/gi)].map((m) =>
    m[1].replace(/-/g, ''),
  )
  if (new Set(mins).size > 1 || mins.some((m) => m.length !== 18)) throw Error('Conflicting MIN')
  const checked = (label) =>
    new RegExp('(?:\\[x\\]|☒|☑)\\s*' + label + ' Rider', 'i').test(text) ? true : null
  return {
    loan_amount: principal,
    note_amount: principal,
    note_date,
    end_date,
    lender_name: name,
    mers_mortgage_identification_number: mins[0] || null,
    recording_date: detail.date,
    loan_identifier: '01073:' + detail.instrument,
    mortgage_type: /FHA Case No/i.test(text) && /Modified for FHA/i.test(text) ? 'Fha' : null,
    occupancy:
      /Borrower shall occupy, establish, and use the Property as Borrower.s principal residence/i.test(
        text,
      )
        ? 'PrimaryResidence'
        : null,
    planned_unit_development_rider_indicator: checked('Planned Unit Development'),
    condominium_rider_indicator: checked('Condominium'),
    interest_rate_type: checked('Adjustable Rate') ? 'Adjustable' : null,
  }
}
function borrower(text, d) {
  const named = one(
    text,
    /"Borrower" is (.{2,140}?)\s*Borrower is the mortgagor under this Security Instrument/gi,
    'sole borrower',
  )[1]
  const [grantor, ...others] = d.values('Grantor')
  if (!grantor || others.length || /\band\b|&/i.test(named)) throw Error('Ambiguous borrower')
  const legal = tidy(named.split(',')[0]).replace(/[.* ]+$/, '')
  if (/\bLLC$/i.test(legal)) {
    if (
      !/limited liability company/i.test(named) ||
      compact(legal) !== compact(grantor) ||
      d.values('Grantee').some((g) => compact(g) === compact(legal))
    )
      throw Error('Ambiguous company role')
    return ['company', { name: legal, sunbiz_document_number: null }]
  }
  const names = upper(grantor).split(' '),
    last = names.shift()
  if (
    !names.length ||
    names.length > 2 ||
    ![...names, last].every((n) => /^[A-Z'-]+$/.test(n)) ||
    compact([...names, last].join(' ')) !== compact(legal)
  )
    throw Error('Borrower name disagrees with recording')
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  return [
    'person',
    {
      birth_date: null,
      first_name: title(names[0]),
      last_name: title(last),
      middle_name: names[1] ? title(names[1]) : null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function collateral(text) {
  const matches = [
    ...text.matchAll(
      /(?:which currently has the address of |(?:Street|Property) Address:\s*)([^,]{2,100}?)(?:,|\s*\[Street\])\s*([A-Za-z '-]+?)\s*,\s*(Alabama|AL) (\d{5})(?:-(\d{4}))?\b/gi,
    ),
  ]
  const labels =
    text.match(/which currently has the address of |(?:Street|Property) Address:\s*/gi) || []
  if (!matches.length || matches.length !== labels.length)
    throw Error('Missing or incomplete collateral address')
  const written = matches.map((m) =>
    tidy(
      m[0]
        .replace(/^.*?(?:address of |address:\s*)/i, '')
        .replace(/\[Street\]/i, '')
        .replace(/\s+,/g, ','),
    ),
  )
  if (new Set(written.map(upper)).size !== 1) throw Error('Conflicting collateral addresses')
  const [, line, city, , zip, plus] = matches[0]
  const address = {
    ...street(line),
    unit_identifier: null,
    city_name: upper(city),
    state_code: 'AL',
    county_name: 'Jefferson',
    country_code: 'US',
    route_number: null,
    postal_code: zip,
    plus_four_postal_code: plus || null,
  }
  if (
    !address.street_suffix_type ||
    /^(UNKNOWN|N A|NONE|UNASSIGNED|NULL|TBD|NA)$/.test(address.city_name) ||
    /^(00000|99999)$/.test(zip)
  )
    throw invalidSourceRecord;
  const ids = [
    ...text.matchAll(/\b(?:A\.?P\.?N\.?|PIN|Parcel ID(?: Number)?)\s*#?\s*:\s*([0-9 .-]+\d)/gi),
  ].map((m) => parcelKey(m[1]))
  if (new Set(ids).size > 1 || ids.some((v) => !/^\d{16}$/.test(v)))
    throw Error('Conflicting mortgage parcel')
  return { address, written: written[0], parcel: ids[0] }
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const req = (n) => caps.find((c) => c.name === n)?.request
  const d = record(await readCapture('record'), load)
  const count = Math.min(d.count, 4)
  if (
    caps.length !== 1 + count ||
    req('record')?.url !== base + 'Document/GetDocumentInformation' ||
    req('record').method !== 'POST' ||
    req('record').body !== 'id=' + d.id
  )
    throw invalidSourceRecord;
  const pages = []
  for (let p = 1; p <= count; p++) {
    const n = 'page-' + p,
      r = req(n),
      q = r?.multiValueQueryString
    const expected = {
      documentId: d.id,
      index: '0',
      pageNum: String(p),
      type: 'normal',
      rotate: '0',
    }
    if (
      r?.url !== base + 'Document/GetDocumentImage' ||
      r.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== 5 ||
      Object.entries(expected).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v)
    )
      throw invalidSourceRecord;
    const bytes = readCaptureBytes(n)
    if (bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71)
      throw Error('Expected a PNG scan')
    const page = ocr(bytes, { pages: 1, engines: true })
    if (page.length !== 1) throw Error('Expected a single recorded page')
    const txt = tidy(page[0].tesseract || page[0].vision || page[0].livetext).replace(/[“”]/g, '"')
    const stamp = one(txt, /Inst\.\s*#\s*(\d+)\s+Pages:\s*(\d+) of (\d+)/gi, 'recorder stamp')
    if (stamp[1] !== d.instrument || Number(stamp[2]) !== p || Number(stamp[3]) !== d.count)
      throw invalidSourceRecord;
    pages.push(txt)
  }
  const filed = one(pages[0], /instrument filed on: (\d{1,2})\/(\d{1,2})\/(\d{4})/gi, 'filing date')
  if ([filed[3], filed[1].padStart(2, '0'), filed[2].padStart(2, '0')].join('-') !== d.date)
    throw invalidSourceRecord;
  const text = pages.join(' ')
  const loan = {
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    lender_name: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    recording_date: null,
    loan_identifier: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  }
  const { address, written, parcel } = collateral(text)
  const [role, party] = borrower(text, d)
  Object.assign(loan, terms(text, d), { borrower_count: 1, property_address_as_written: written })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of caps) {
    await writeJson(source(name), request)
    if (input.capture_documents?.[name])
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
  }
  async function emit(type, fields, includeIndex = true) {
    await writeJson(type, fields)
    for (const { name } of caps)
      if (name !== 'record' || includeIndex)
        await link(type + '_has_source_http_request', type, source(name))
  }
  await emit('loan', loan)
  await emit('normalized_address', address, false)
  await emit('deed', { deed_type: 'Mortgage', instrument_number: d.instrument })
  await emit(role, party)
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link(role + '_has_loan', role, 'loan')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel }, false)
    await link('parcel_has_loan', 'parcel', 'loan')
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
