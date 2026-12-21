const clean = (s) =>
  String(s ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
const key = (s) =>
  clean(
    clean(s)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, ' '),
  )
function agree(values, label, required = true) {
  const unique = [...new Set(values)]
  if (unique.length > 1 || (!unique.length && required))
    throw Error('Missing or conflicting ' + label)
  return unique[0] ?? null
}
function dateOk(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function spelled(n) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  if (n < 20) return small[n]
  for (const [size, word] of [
    [1000000, 'MILLION'],
    [1000, 'THOUSAND'],
    [100, 'HUNDRED'],
  ]) {
    if (n >= size)
      return spelled(Math.floor(n / size)) + ' ' + word + (n % size ? ' ' + spelled(n % size) : '')
  }
  return (
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')[
      Math.floor(n / 10)
    ] + (n % 10 ? ' ' + small[n % 10] : '')
  )
}
function money(raw) {
  const value = raw.replace(/\s/g, '')
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(value)) throw Error('Malformed amount')
  return Number(value.replace(/[$,]/g, ''))
}

function iso(raw) {
  const months = 'January February March April May June July August September October November December'.toUpperCase().split(' ')
  const [month, day, year] = raw.toUpperCase().split(/[, /]+/)
  const number = /^\d+$/.test(month) ? Number(month) : months.indexOf(month) + 1
  const date = year + '-' + String(number).padStart(2, '0') + '-' + day.padStart(2, '0')
  if (!dateOk(date) || date <= '1900-01-01') throw invalidSourceRecord;
  return date
}

function recording(input, readCaptureBytes, ocr) {
  const captures = input.captures.captures
  const c = captures[0]
  const id = /^mortgage-(\d+)-(\d{4}-\d\d-\d\d)-([1-9]\d*)$/.exec(c?.name)
  const req = c?.request
  const q = req?.multiValueQueryString
  if (captures.length !== 1 || !id || !input.capture_documents?.[c.name] ||
      req?.url !== 'https://cc.co.bastrop.tx.us/Controls/printHelper.aspx' || req.method !== 'GET' ||
      Object.keys(q || {}).join() !== 'r' || !Array.isArray(q.r) || q.r.length !== 1 || !/^0\.\d+$/.test(q.r[0]))
    throw invalidSourceRecord;
  const bytes = readCaptureBytes(c.name)
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('Original PDF required')
  const pages = ocr(bytes, { engines: true, pages: 4 })
  if (pages.length !== Math.min(Number(id[3]), 4)) throw invalidSourceRecord;
  const stamps = []
  const numbers = []
  const seen = new Set()
  for (const [i, page] of pages.entries()) {
    const lines = Object.values(page).map(clean).filter(Boolean)
    if (!lines.length || seen.has(lines[0])) throw Error('Unreadable or duplicated page')
    seen.add(lines[0])
    for (const line of lines) {
      if (!i && /OFFICIAL PUBLIC RECORDS/i.test(line) && /Bastrop Texas/i.test(line.slice(0, 500))) {
        for (const m of line.slice(0, 500).matchAll(/([A-Z]+ \d{1,2}, \d{4}) \d{1,2}:\d\d:\d\d [AP]M (\d{8,12})\b/gi))
          stamps.push({ date: iso(m[1]), number: m[2] })
      }
      if (i && /ELECTRONICALLY RECORDED OFFICIAL PUBLIC RECORDS/i.test(line))
        throw Error('Multiple recordings')
      for (const m of line.matchAll(/\bLOAN\s*#\s*:?\s*(\d{5,})/gi)) numbers.push(m[1])
      const footer = /\bPage (\d+) of (\d+)\b/i.exec(line.slice(-170))
      if (footer && +footer[1] !== i + 1 && +footer[1] <= +footer[2]) throw Error('Page order conflict')
    }
  }
  agree(numbers, 'loan reference', false)
  const date = agree(stamps.map(s => s.date), 'recorded date')
  const instrument = agree(stamps.map(s => s.number), 'instrument number')
  if (date !== id[2] || instrument !== id[1] || Date.parse(date) > Date.now()) throw invalidSourceRecord;
  const texts = Object.keys(pages[0]).map(k => clean(pages.map(p => p[k] || '').join(' ')))
  if (!texts.some(t => /\bDEED OF *TRUST\b/i.test(t)) ||
      texts.some(t => /line of credit|credit (?:limit|line)|revolving credit|maximum principal|reverse mortgage|open.end (?:mortgage|deed)|modification of (?:mortgage|deed of trust)/i.test(t)))
    throw invalidSourceRecord;
  return { c, texts, date, instrument }
}

// Only the payment clause of the Note definition, or the fixed
// principal in Secured Debt. Check number words independently.
function principal(texts) {
  const amounts = [], words = []
  for (const text of texts) {
    const clauses = [...text.matchAll(/(?:Note to pay Lender|Borrower owes Lender) (.{1,310}?)Dollar[s$] *\(U\.?S[.,]{1,2} [$S] *([\d ,]+\. *\d *\d) *\)? *plus interest/gi)]
    if (clauses.length > 1) throw Error('Multiple note principals')
    for (const m of clauses) amounts.push(money(m[2]))
    for (const m of text.matchAll(/(?:Note to pay Lender|Borrower owes Lender) (?:• )?([A-Z -]{2,180}?) AND (NO|\d\d) *\/100/gi))
      words.push(key(m[1]).replace(/ /g, '') + (m[2].toUpperCase() === 'NO' ? '00' : m[2]))
    for (const m of text.matchAll(/SECURED DEBT\..{1,300}?principal sum of U\.S\. (\$[\d,]+[.:]\d\d) with interest/gi))
      amounts.push(money(m[1].replace(':', '.')))
  }
  const amount = agree(amounts, 'note principal')
  if (!(amount > 0 && amount < 1e9)) throw invalidSourceRecord;
  const value = agree(words, 'principal words', false)
  if (value && value !== spelled(Math.floor(amount)).replace(/ /g, '') + amount.toFixed(2).slice(-2))
    throw invalidSourceRecord;
  if (!value && amounts.length < 2) throw Error('Missing independent check on principal')
  for (const text of texts) {
    for (const m of text.matchAll(/(?:Dollar[s$] *\(U\.?S[.,]{1,2}|principal (?:amount|sum)(?: of)?(?: U\.S\.)?:?) *\$ *([\d, ]+[.:] *\d *\d)/gi))
      if (money(m[1].replace(':', '.')) !== amount) throw invalidSourceRecord;
  }
  return amount
}

function collateral(texts) {
  const sites = []
  for (const t of texts) {
    const flat = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const counties = [...flat.matchAll(/property located in (?:the )?County (?:\[Type of Recording Jurisdiction\] )?of ([A-Z]+)\b/gi)]
    if (counties.some(m => m[1].toUpperCase() !== 'BASTROP')) throw Error('Conflicting collateral county')
    const starts = [...flat.matchAll(/which currently has the address of |The property is located in Bastrop at /gi)]
    if (starts.length > 1) throw Error('Multiple collateral addresses')
    if (!starts.length) continue
    const start = starts[0]
    const secured = /^The property/i.test(start[0])
    const after = flat.slice(start.index + start[0].length, start.index + start[0].length + 170)
    // Do not treat the grantor residence, lender or return address as collateral.
    const m = secured
      ? /^[^\d]{0,14}([1-9]\d* [A-Z0-9 .,'-]+?) *,? (Texas|TX) (\d{5}(?:-\d{4})?)[^\d]{0,8}\(Address\)/i.exec(after)
      : /^(.{1,115}?) *,? (Texas|TX|lexas) (\d{5}(?:-\d{4})?|\d{4}%)\s*[^\d]{0,9}Property Address/i.exec(after)
    if (!m) throw Error('Unreadable property address')
    const raw = clean(m[1].replace(/[[(](?:Stree[tf]|City)(?:[\])]|\b)/gi, ' ').replace(/ +,/g, ',')).replace(/,$/, '')
    const line = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (Way|Dr|Drive|Ln|Lane|St|Street|Rd|Road|Ave|Avenue|Cir|Circle|Blvd|Boulevard|Ct|Court|Trl|Trail|Cv|Cove|Rdg|Ridge|Loop|Pl|Place|Pkwy|Parkway)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:Unit|Ste|Suite|Apt|#) *([A-Z0-9-]+))?(?:,? ([A-Z '-]+))?$/i.exec(raw)
    if (!line || !/[A-Z]/i.test(line[3]) || /\b(?:UNKNOWN|UNK|NONE|NULL|TBD|PENDING|NA|UNASSIGNED|REDACTED|WITHHELD|NO ADDRESS|VACANT|UNAVAILABLE|CONFIDENTIAL|X+)\b/i.test(raw) ||
        /\b(?:UNIT|SUITE|APT|STE|BLDG|LOT)\b/i.test(line[3] + ' ' + (line[7] || '')) || /^0+$/.test(line[6] || ''))
      throw invalidSourceRecord;
    const suffix = line[4].toUpperCase()
    const fields = {
      street_number: line[1], street_pre_directional_text: line[2]?.toUpperCase() || null,
      street_name: line[3].toUpperCase(), street_post_directional_text: line[5]?.toUpperCase() || null,
      street_suffix_type: { STREET: 'St', LANE: 'Ln', DRIVE: 'Dr', ROAD: 'Rd', COURT: 'Ct', PLACE: 'Pl',
        AVENUE: 'Ave', CIRCLE: 'Cir', BOULEVARD: 'Blvd', TRAIL: 'Trl', COVE: 'Cv', PARKWAY: 'Pkwy', RIDGE: 'Rdg'
      }[suffix] || suffix[0] + suffix.slice(1).toLowerCase(),
      unit_identifier: line[6]?.toUpperCase() || null, route_number: null,
    }
    sites.push({ fields, city: line[7]?.toUpperCase(), state: m[2], zip: m[3], raw, comma: /, *$/.test(m[1]) || /, *(?:Texas|TX|lexas) /i.test(m[0]) })
  }
  if (!texts.some(t => /(?:County (?:\[Type of Recording Jurisdiction\] )?of Bastrop|property is located in Bastrop at)/i.test(t)))
    throw invalidSourceRecord;
  agree(sites.map(s => JSON.stringify(s.fields)), 'collateral street or unit')
  const city = agree(sites.map(s => s.city).filter(Boolean), 'collateral city')
  const zip = agree(sites.map(s => s.zip).filter(v => !v.endsWith('%')), 'collateral ZIP')
  const site = sites.find(s => s.city && /^(Texas|TX)$/i.test(s.state))
  if (!site || !/^7\d{4}/.test(zip) || sites.some(s => s.zip.endsWith('%') && s.zip.slice(0, 4) !== zip.slice(0, 4)))
    throw invalidSourceRecord;
  return { address: { ...site.fields, country_code: 'US', county_name: 'Bastrop', state_code: 'TX',
      city_name: city, postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) || null },
    written: site.raw + (site.comma ? ', ' : ' ') + site.state + ' ' + zip }
}

function borrowers(texts, lender, trustee) {
  const defs = texts.flatMap(t => [...t.matchAll(/\(A\) ["'*]?Borrower["']? is (.{1,215}?) currently residing/gi)]
    .map(m => clean(m[1]).toUpperCase().replace(/, HUSBAND AN[DP] WIFE"?$/, '')))
  if (!defs.length && texts.every(t => /SECURED DEBT\..{1,140}Grantor's note/i.test(t)))
    for (const t of texts) {
      const m = /GRANTOR: ([A-Z '-]+), (?:a|an) (?:single|unmarried|married) person, currently residing/i.exec(t)
      if (m) defs.push(m[1].toUpperCase())
    }
  if (defs.length < 2 || new Set(defs).size !== 1) return []
  const def = defs[0]
  if (/\b(?:MERS|LENDER|TRUSTEE|AS|GUARANTOR|NOMINEE|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(def))
    return []
  if (/^[A-Z][A-Z0-9 .'-]+,? (?:AGENCY|LLC|CORPORATION|INC\.?|LTD\.?)$/.test(def) &&
      !/\b(?:AND|OR)\b/.test(def) && lender && trustee && ![key(lender), key(trustee)].some(p => p.includes(key(def)) || key(def).includes(p)))
    return [['company', { name: def, sunbiz_document_number: null }]]
  const names = def.replace(/, (?:A|AN) (?:UNMARRIED|SINGLE|MARRIED) (?:PERSON|MAN|WOMAN),?$/, '').split(' AND ')
  const result = []
  for (const n of names) {
    if (
      /\b(?:AGENCY|LLC|CORP|COMPANY|INC|PARTNERS|TRUST|TRUSTEE|ESTATE|CORPORATION|MERS|BANK|MARRIED|SINGLE|SPOUSE|HUSBAND|WIFE|UNMARRIED|LENDER|PARTNERSHIP|LIMITED|ASSOCIATION|HOLDINGS|PROPERTIES)\b/.test(
        n,
      )
    )
      return []
    const suffix = / (III|II|IV|JR|SR)$/.exec(n)?.[1]
    const m = /^([A-Z]{2,}) (?:([A-Z]+) )?([A-Z]{2,})$/.exec(
      suffix ? n.slice(0, -suffix.length - 1) : n,
    )
    if (!m) return []
    const proper = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    result.push([
      'person',
      {
        first_name: proper(m[1]),
        middle_name: proper(m[2]),
        last_name: proper(m[3]),
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  return result
}

function parse(d) {
  const texts = d.texts
  const matches = re => texts.flatMap(t => [...t.matchAll(re)])
  const address = collateral(texts)
  const loan_amount = principal(texts)
  const note_date = agree(matches(/(?:promissory note (?:signed by Borrower and )?|Grantor's note )dated,? ([a-z]+ \d{1,2},? *\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/gi)
    .map(m => iso(m[1])), 'note date')
  const end_date = agree(matches(/(?:in full not later than|due and payable on) ([a-z]+ \d{1,2},? *\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/gi)
    .map(m => iso(m[1])), 'maturity', false)
  if (note_date > d.date || (end_date && end_date <= note_date)) throw invalidSourceRecord;
  const lenders = matches(/(?:["']Lender["'] is |LENDER: )(.{2,100}?)(?:\.\.? (?:TEXAS|Lender is a)|, a corporation organized| organized and existing)/gi)
    .map(m => clean(m[1]))
  agree(lenders.map(key), 'lender')
  const lender_name = lenders[0]
  if (/^MERS\b|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS/i.test(lender_name)) throw Error('Ambiguous lender')
  const trustees = matches(/(?:["']Trustee["'*] is,? |TRUSTEE: )([A-Z][A-Z .'-]{1,72}?)(?:\.? [-*]?Trustee'?s |, \d)/gi).map(m => m[1])
  const trustee_name = new Set(trustees.map(key)).size === 1 ? trustees[0] : null
  const parties = borrowers(texts, lender_name, trustee_name)
  const parcel = agree(matches(/\b(?:APN|Parcel (?:ID|Number)|Tax ID)\s*#?\s*:?\s*(\d{4,10})\b/gi).map(m => m[1]), 'parcel', false)
  if (parcel && /^0+$/.test(parcel)) throw invalidSourceRecord;
  const min = agree(matches(/\bM *I *N\s*[#:]? *((?:\d[ -]*){17}\d)\b/gi).map(m => m[1].replace(/\D/g, '')), 'MIN', false)
  const has = re => texts.some(t => re.test(t))
  const checked = label => has(new RegExp('(?:^| )\\[?[X×][\\])]? ' + label, 'i'))
  // Count note obligors only when the deed explicitly ties the entire
  // named borrower list to the Note. An AKA is not an additional borrower.
  const borrowersOnNote = texts.map(t => {
    const m = /\(B\) ["']Borrower["'] is\/are (.{1,260}?) TEXAS-+Deed of Trust.{1,130}?who is\/are obligated under the Note/i.exec(t)
    if (!m || !/^[A-Z ,.'-]+$/i.test(m[1])) return null
    const names = m[1].split(/ and /i)
    return names.every(n => /^[A-Z .'-]+(?: AKA,? [A-Z .'-]+)?,? (?:an )?unmarried person$/i.test(n)) ? names.length : null
  })
  const loan = {
    loan_identifier: '48021:' + d.instrument, recording_date: d.date,
    loan_amount, note_amount: loan_amount, note_date, end_date, lender_name, trustee_name,
    mortgage_type: has(/FHA Case|Modified for FHA|FHA Texas Security Instrument/i) ? 'Fha' : checked('V\\.?A\\.? Rider') ? 'Va' : null,
    property_address_as_written: address.written,
    borrower_count: borrowersOnNote.every(n => n === borrowersOnNote[0]) ? borrowersOnNote[0] : null,
    loan_closing_date: null, loan_term_months: null, note_rate_percent: null,
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    loan_purpose_type: has(/this is a purchase money/i) ? 'Purchase' : has(/refinance of an existing loan/i) ? 'Refinance' : null,
    mers_mortgage_identification_number: min,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    lien_priority_type: has(/Cash Out - First Lien/i) ? 'FirstLien' : null,
    condominium_rider_indicator: checked('Condominium Rider') || null,
    planned_unit_development_rider_indicator: checked('Planned Unit Development [RB]ider') || null,
    prepayment_penalty_indicator: has(/payable in advance at any time without penalty/i) ? false : null,
  }
  return { loan, address: address.address, parcel, parties }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const d = recording(input, readCaptureBytes, ocr)
  const { loan, address, parcel, parties } = parse(d)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const source = 'source_http_request'
  await writeJson(source, d.c.request)
  await link('source_http_request_has_source_document', source, input.capture_documents[d.c.name])
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  await emit('loan', loan)
  await emit('normalized_address', address)
  await link('loan_has_address', 'loan', 'normalized_address')
  await emit('deed', {
    deed_type: 'Deed of Trust',
    instrument_number: d.instrument,
  })
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, [type, value]] of parties.entries()) {
    const name = type + '_' + i
    await emit(type, value, name)
    await link(type + '_has_loan', name, 'loan')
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
