export const config = { timeoutMs: 300000 }
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
function unique(values, label) {
  const strings = [...new Set(values)]
  if (strings.length !== 1) throw Error('Missing or conflicting ' + label)
  return strings[0]
}
function stamp(pages, book, page, date, no) {
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  if (!pages.length || pages.length > 4) throw Error('Missing first pages')
  for (const [i, p] of pages.entries()) {
    const marks = Object.values(p)
      .map((t) => /^BK\s*(\d+)\s+PG\s*(\d+)(?:\s*-\s*(\d+)\s*\((\d+)\))?\s*DOC#\s*(\d+)/i.exec(t.trim()))
      .filter(Boolean)
    if (
      !marks.length ||
      marks.some(
        (m) =>
          m[1] !== book ||
          Number(m[2]) !== Number(page) + i ||
          m[5] !== no ||
          (i === 0 &&
            (m[2] !== page ||
              Number(m[3]) - Number(page) + 1 !== Number(m[4]) ||
              Math.min(4, Number(m[4])) !== pages.length)),
      )
    )
      throw Error('Wrong or truncated registry scan')
  }
  const heads = Object.values(pages[0]).map((t) => clean(t.slice(0, 240)))
  if (
    !heads.some((h) => h.includes('ORANGE COUNTY, NORTH CAROLINA') && h.includes('RECORDED: ' + day)) ||
    heads.some((h) => [...h.matchAll(/RECORDED: (\d+\/\d+\/\d+)/g)].some((m) => m[1] !== day))
  )
    throw invalidSourceRecord;
}
function collateral(readings) {
  const raw = readings.map(clean)
  const counties = raw.flatMap((t) =>
    [
      ...t.matchAll(
        /PROPERTY LOCATED IN THE COUNTY (?:\[TYPE OF RECORDING JURISDICTION\] )?OF ([A-Z]+)/g,
      ),
    ].map((m) => m[1]),
  )
  if (unique(counties, 'county') !== 'ORANGE') throw invalidSourceRecord;
  const ids = raw.flatMap((t) =>
    [
      ...t.matchAll(
        /\b(?:PARCEL ID(?: NUMBER(?:\(S\))?)?|APN|PIN)\s*[#:]*(?:\s*)([A-Z0-9.-]+)(?:\s*[,;\/]?\s*(\d{5,}))?/g,
      ),
    ].map((m) => {
      if (m[2] || !/^(?!0{10})\d{10}$/.test(m[1])) throw Error('Unresolved PIN')
      return m[1]
    }),
  )
  // Orange Land Records stamps the PIN above OCLR. Check it against any
  // collateral identifier in the body, without consulting an outside index.
  for (const t of raw) {
    const mark = /\b(\d{10}) OCLR\s*:/.exec(t.slice(0, 320))
    if (mark) ids.push(mark[1])
  }
  const id = ids.length ? unique(ids, 'PIN') : null
  const lines = []
  for (const t of readings) {
    const labels =
      t.match(/which currently has the address of|property address:|commonly known as:/gi) || []
    if (labels.length > 1) throw Error('Multiple property address labels')
    const m =
      /which currently has the address of\s+([\s\S]{6,145}?\b(?:NC|North Carolina)\s+\d{5}(?:-\d{4})?)/i.exec(
        t,
      )
    if (m)
      lines.push(
        m[1]
          .replace(/[\[(](?:Street|City|Cily)[\])]/gi, '')
          .replace(/\s+/g, ' ')
          .replace(/ ,/g, ',')
          .trim(),
      )
  }
  const forms = {
    ST: 'St',
    STREET: 'St',
    AVE: 'Ave',
    AVENUE: 'Ave',
    CT: 'Ct',
    COURT: 'Ct',
    RD: 'Rd',
    ROAD: 'Rd',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    WAY: 'Way',
    TRL: 'Trl',
    TRAIL: 'Trl',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
  }
  const parsed = lines
    .map((x) =>
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|SE|NW|SW) )?([A-Z0-9' -]+?) (ST|STREET|AVE|AVENUE|CT|COURT|RD|ROAD|DR|DRIVE|LN|LANE|WAY|TRL|TRAIL|CIR|CIRCLE|PL|PLACE|BLVD|BOULEVARD)\.?,? (?:(?:UNIT |APT |#)([A-Z0-9-]+),? )?([A-Z' -]+),? (?:NC|NORTH CAROLINA) (\d{5})(?:-(\d{4}))?$/.exec(
        clean(x),
      ),
    )
    .filter(Boolean)
  const match = JSON.parse(
    unique(
      parsed.map((m) => JSON.stringify(m.slice(1))),
      'property address',
    ),
  )
  const [num, pre, name, type, unit, city, postal, plus] = match
  if (
    !/[A-Z]/.test(name) ||
    /\b(AND|BOX|UNIT|APT|STE|BLDG|LOT|SUITE|UNKNOWN|TBD|UNASSIGNED|UNNAMED|NONE|VACANT|MULTIPLE|NULL|VARIOUS|UNAVAILABLE|NA|NO ADDRESS|NOT ASSIGNED)\b/.test(
      [name, city, unit].join(' '),
    ) ||
    /^(UNIT|APT|SUITE|STE|BLDG|LOT|N|S|E|W)\b/.test(city) ||
    /^(00000|99999)$/.test(postal) ||
    /^0+$/.test(unit || '') ||
    lines.some((l) => /^\d+/.test(l) && l.split(' ')[0] !== num)
  )
    throw invalidSourceRecord;
  return {
    id,
    written: lines.find((l) => clean(l) === parsed[0][0]),
    address: {
      street_number: num,
      street_name: name,
      street_pre_directional_text: pre,
      street_post_directional_text: null,
      street_suffix_type: forms[type],
      unit_identifier: unit,
      route_number: null,
      city_name: city,
      county_name: 'Orange',
      state_code: 'NC',
      country_code: 'US',
      postal_code: postal,
      plus_four_postal_code: plus,
    },
  }
}
function calendar(value) {
  const parts = /^([A-Za-z]+) (\d{1,2}|I),? (\d{4})$/i.exec(value || '')
  if (!parts) throw Error('Missing note date or maturity')
  const month =
    'jan feb mar apr may jun jul aug sep oct nov dec'
      .split(' ')
      .indexOf(parts[1].slice(0, 3).toLowerCase()) + 1
  const iso =
    parts[3] + '-' + String(month).padStart(2, '0') + '-' + parts[2].replace('I', '1').padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}

// Cross-check the original principal. A scan can confuse 3 and 5 even
// when the loan documents are otherwise legible. Ignore recording fees,
// later balances and maximum secured amounts.
function confirmPrincipal(flat, principal) {
  const written = /(?:owes Lender|to pay Lender) ([A-Za-z -]+?) (?:and )?(NO|\d{2})\/100/i.exec(flat)
  const words = written?.[1]
  if (!words) throw Error('No written principal to confirm OCR')
  const small =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    )
  const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
  let total = 0,
    part = 0
  for (const word of words.toLowerCase().split(/[- ]+/)) {
    if (word === 'and') continue
    if (word === 'million' || word === 'thousand') {
      total += part * (word === 'million' ? 1000000 : 1000)
      part = 0
    } else if (word === 'hundred') part *= 100
    else if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += tens.indexOf(word) * 10
    else throw Error('Unknown written amount')
  }
  if ((total + part) * 100 + Number(written[2].replace(/NO/i, '0')) !== Math.round(principal * 100))
    throw Error('Written principal conflicts with OCR amount')
}

function terms(readings) {
  const t = readings.map((v) => v.replace(/\s+/g, ' ').replace(/\s+,/g, ','))
  if (
    !t.some((s) => /DEED OF TRUST/i.test(s.slice(0, 1400))) ||
    t.some((s) =>
      /CREDIT LIMIT|LINE OF CREDIT|OPEN.END CREDIT|REVOLVING CREDIT|SATISFACTION OF|RELEASE OF DEED OF TRUST|MODIFICATION AGREEMENT|ASSIGNMENT OF DEED OF TRUST/i.test(
        s,
      ),
    )
  )
    throw invalidSourceRecord;
  const all = (re) => t.flatMap((s) => [...s.matchAll(re)].map((m) => m[1].trim()))
  const noteDate = unique(
    all(/promissory no[tl]e (?:signed by Borrower and )?dated ([a-z]+ \d{1,2},? \d{4})/gi).map(calendar),
    'note date',
  )
  const maturity = unique(all(/not later than ([a-z]+ \d{1,2},? \d{4})/gi).map(calendar), 'maturity')
  const numeric = (v) => Number(v.replace(/[, ]/g, ''))
  const amount = unique(
    all(/Dollars\s*\(U\.S\.\s*\$\s*([\d, ]+\.\s*\d{2})\s*\)/gi).map(numeric),
    'principal',
  )
  if (
    !(amount > 0) ||
    all(
      /(?:loan amount|(?:original )?principal (?:sum|amount)|note amount)\s*(?:of|:)?\s*\$\s*([\d, ]+(?:\.\s*\d{2})?)/gi,
    ).some((v) => numeric(v) !== amount)
  )
    throw invalidSourceRecord;
  const words = all(/(to pay Lender [A-Za-z -]+? (?:NO|\d\d)\/100)/gi)
  if (!words.length) throw Error('Missing written principal')
  for (const s of words) confirmPrincipal(s.replace(/HUNDREDTHOUSAND/gi, 'HUNDRED THOUSAND'), amount)
  const defs = all(/\(A\) ["'*’]?Borrower["'’]? is (.{2,210}?)\s*,?\s*c[a-z]{5,11}ly\s*residing at/gi)
  const names = unique(
    defs.map((v) =>
      clean(v)
        .replace(
          /,? (?:HUSBAND AND WIFE|WIFE AND HUSBAND|AN? (?:UNMARRIED|MARRIED|SINGLE) (?:PERSON|COUPLE)|UNMARRIED)\b,?/g,
          '',
        )
        .replace(/,$/, ''),
    ),
    'borrower definition',
  ).split(' AND ')
  const lenders = all(/\(B\) ["'*’“]{0,2}Lender["'l’”]?\s*is (.{2,120}?)\s*\.?\s+Lender\s*is/gi)
  const trustees = all(
    /\(C\) ["'*’“]{0,2}Trustee["'l’”]?\s*is (.{2,92}?)(?:\.*\s+(?:Trust(?:ee|ec)['’]s address|Initials:|Initals:|NORTH CAROLINA))/gi,
  )
  function party(values, label) {
    const name = unique(
      values.map((v) => clean(v).replace(/\.+$/, '')),
      label,
    )
    if (!/^[A-Z][A-Z &',.()-]+$/.test(name)) throw Error('Unclear ' + label)
    return values[0].replace(/\.+$/, '')
  }
  let lender = party(lenders, 'lender')
  if (/, LIC$/i.test(lender)) {
    const corrected = lender.slice(0, -3) + 'LLC'
    if (
      !t.every((s) => s.includes(corrected)) ||
      !t.some((s) => /Lender is a Limited Liability Company/i.test(s))
    )
      throw Error('Unconfirmed lender legal form')
    lender = corrected
  }
  const trustee = party(trustees, 'trustee')
  if (
    new Set(names).size !== names.length ||
    names.some(
      (v) =>
        !/^[A-Z.' -]+$/.test(v) ||
        /\b(LLC|LTD|INC|BANK|TRUST|TRUSTEE|COMPANY|CORP|AKA|SPOUSE|MARRIED|PERSON|HEIRS|UNMARRIED|ESTATE|PARTNERSHIP|FUND)\b|L\.L\.C/.test(
          v,
        ) ||
        [lender, trustee].some((x) => clean(x) === v),
    )
  )
    throw Error('Unresolved borrower role')
  const mins = all(/\bMIN[:.]?\s*([\d-]{10,})/gi).map((v) => v.replace(/-/g, ''))
  const min = mins.length ? unique(mins, 'MIN') : null
  if (
    min &&
    (!/^\d{18}$/.test(min) ||
      [...min].reduce((s, v, i) => {
        const d = Number(v) * (i % 2 ? 1 : 2)
        return s + (d > 9 ? d - 9 : d)
      }, 0) % 10)
  )
    throw Error('Invalid MIN')
  // A checked square can also OCR as a single asterisk between rider labels.
  const rider = (name) =>
    t.some((s) =>
      new RegExp('(?:^|\\s)(?:[×X☒✓]|(?<=RIDER )\\*|[f\\[(][xX]\\])\\s*' + name + ' RIDER\\b', 'i').test(
        s,
      ),
    )
      ? true
      : null
  const flat = t.join(' ')
  return {
    names,
    loan: {
      loan_amount: amount,
      note_amount: amount,
      note_date: noteDate,
      end_date: maturity,
      lender_name: lender,
      trustee_name: trustee,
      borrower_count: names.length,
      mers_mortgage_identification_number: min,
      mortgage_type: /FHA Case No\.|FHA North Carolina Deed of Trust/i.test(flat) ? 'Fha' : null,
      loan_purpose_type: /PURCHASE MONEY DEED OF TRUST/i.test(flat) ? 'Purchase' : null,
      occupancy:
        /Borrower (shall|must) occupy, establish, and use the Property as Borrower's principal residence/i.test(
          flat,
        )
          ? 'PrimaryResidence'
          : null,
      planned_unit_development_rider_indicator: rider('PLANNED UNIT DEVELOPMENT'),
      condominium_rider_indicator: rider('CONDOMINIUM'),
      interest_rate_type: rider('ADJUSTABLE RATE') ? 'Adjustable' : null,
      loan_closing_date: null,
      loan_term_months: null,
      note_rate_percent: null,
      lien_priority_type: null,
      prepayment_penalty_indicator: null,
    },
  }
}
async function mapPreparedRecord(h) {
  const { input, writeJson, writeRelationship } = h
  const list = input.captures.captures,
    c = list[0],
    no = input.captures.request_identifier
  const m = /^instrument-(20\d\d-\d\d-\d\d)-(\d+)-(\d+)$/.exec(c?.name)
  if (
    !m ||
    list.length !== 1 ||
    typeof no !== 'string' ||
    !/^\d{1,12}$/.test(no) ||
    c.request.method !== 'GET' ||
    !/^https:\/\/rod\.orangecountync\.gov\/OrangeNCNW\/ProcessedImages\/[0-9_]+doc_\d+\.pdf$/.test(
      c.request.url,
    ) ||
    !input.capture_documents[c.name]
  )
    throw Error('Expected one original Orange County PDF')
  const [, date, book, page] = m
  if (new Date(date).toISOString().slice(0, 10) !== date) throw invalidSourceRecord;
  const bytes = h.readCaptureBytes(c.name)
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('Missing original scan')
  const pages = h.ocr(bytes, { engines: true, pages: 4 })
  stamp(pages, book, page, date, no)
  const readings = Object.keys(pages[0])
    .filter((k) => pages.every((p) => p[k]))
    .map((k) => pages.map((p) => p[k]).join('\n'))
  const { id, written, address } = collateral(readings),
    { loan, names } = terms(readings)
  if (loan.note_date > date || loan.note_date <= '1900-01-01' || loan.end_date <= loan.note_date)
    throw invalidSourceRecord;
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'link_' + ++sequence })
  async function put(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  await put('normalized_address', address)
  await put('deed', { book, page, instrument_number: no, deed_type: 'Deed of Trust' })
  await put('loan', {
    ...loan,
    loan_identifier: '37135:' + no,
    recording_date: date,
    property_address_as_written: written,
  })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  if (id) {
    await put('parcel', { parcel_identifier: id })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  for (const [i, name] of names.entries()) {
    const key = 'person_' + i,
      parts = name.replace(/\./g, '').split(' ')
    const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
    if (suffix) parts.pop()
    if (parts.length < 2 || parts.length > 4) throw Error('Ambiguous borrower name')
    await put(
      'person',
      {
        first_name: title(parts.shift()),
        last_name: title(parts.pop()),
        middle_name: title(parts.join(' ')) || null,
        suffix_name: suffix || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      key,
    )
    await link('person_has_loan', key, 'loan')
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
