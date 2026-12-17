const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const json = async (name) => JSON.parse(await readCapture(name))
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  const p = await json('parcel')
  const id = p.pin + '-' + p.pinExt
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin?.replace(/-/g, '') === p.pin)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    request('search').multiValueQueryString.query[0] !== id ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    p.parcelId !== p.reid ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    !p.physicalAddressStreetNumber ||
    !p.physicalAddressStreetName ||
    !p.physicalAddressCity ||
    !/^\d{5}$/.test(p.physicalAddressZip) ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw Error('Unverified Guilford parcel')
  const locality = [p.physicalAddressCity, p.physicalAddressState, p.physicalAddressZip].join(' ')
  if (clean(p.propertyAddress2).replace(/-\d{4}$/, '') !== clean(locality))
    throw Error('Conflicting locality')
  const street = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
    p.physicalAddressStreetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    clean(street) !== clean(p.locationAddress) ||
    (p.physicalAddressStreetMisc && !/^(?:UNIT |APT |#)[A-Z0-9-]+$/.test(p.physicalAddressStreetMisc))
  )
    throw Error('Conflicting or incomplete street or unit')
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Guilford',
    state_code: 'NC',
    country_code: 'US',
    postal_code: p.physicalAddressZip,
    plus_four_postal_code: p.physicalAddressPlus || null,
  }
  await entity('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', key('search'))
  return { p, id, address, entity, link, request, captures, json, key }
}

// The GIS image service prefixes the PDF with a PHP diagnostic. GraphicsMagick
// uses pixel dimensions for MediaBox but points for CropBox. Render the scan at
// CropBox size while retaining byte offsets and the untouched source capture.
function scan(bytes) {
  const start = bytes.subarray(0, 512).toString().indexOf('%PDF-')
  if (start < 0) throw Error('No recorded image')
  const pdf = bytes.subarray(start)
  for (let i = 0; i < pdf.length; i++) {
    if (pdf[i] !== 47 || pdf[i + 1] !== 77 || pdf[i + 2] !== 101) continue
    const match = /^\/MediaBox \[0 0 (\d+ \d+)\]\s*\/CropBox \[0 0 (\d+ \d+)\]/.exec(
      pdf.subarray(i, i + 100).toString(),
    )
    if (!match || match[2].length > match[1].length) continue
    const points = match[2].padEnd(match[1].length)
    for (let j = 0; j < points.length; j++) pdf[i + '/MediaBox [0 0 '.length + j] = points.charCodeAt(j)
  }
  return pdf
}

export const config = { timeoutMs: 300000 }

function stamp(pages, book, page) {
  const versions = Object.values(pages[0])
  const instruments = new Set()
  const dates = new Set()
  let complete = false
  for (const first of versions) {
    const header = first.slice(0, 500)
    const mark = /Book\s+(\d+)\s+Page\s+(\d+)/i.exec(header)
    if (!mark || !/GUILFORD CO(?:UNTY)?,? NC/i.test(header)) continue
    if (mark[1] !== book || mark[2] !== page) throw Error('Recording book/page conflict')
    const range = /PG:\s*(\d+)\s*[-–]\s*(\d+)\b/i.exec(header)
    if (range && range[1] === page && Number(range[2]) - Number(page) + 1 === pages.length)
      complete = true
    const inst = /(?:RECORDED:\s*|\n)(20\d{8})\b/.exec(header)
    if (inst) instruments.add(inst[1])
    const date = /(\d{2})[/-](\d{2})[/-](20\d{2})/.exec(header)
    if (date) dates.add(date[3] + '-' + date[1] + '-' + date[2])
  }
  const [number] = instruments
  const [date] = dates
  if (
    !complete ||
    instruments.size !== 1 ||
    dates.size !== 1 ||
    !number.startsWith(date.slice(0, 4)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Incomplete or ambiguous Guilford recording stamp')
  return { number, date }
}

function canonical(v) {
  const terms = {
    STREET: 'ST',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    LANE: 'LN',
    PLACE: 'PL',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
  }
  return clean(v)
    .replace(/NORTH CAROLINA/g, 'NC')
    .replace(/[.,]/g, '')
    .replace(/\b[A-Z]+\b/g, (w) => terms[w] || w)
    .replace(/\s+/g, ' ')
}

function collateral(text, p) {
  const ids = [
    ...text.matchAll(
      /\b(?:(?:Parcel|Property) ID(?: Number| No\.?)?|Tax Parcel No\.?)\s*[:#]?\s*(\d[\d-]{2,15})/gi,
    ),
  ]
  if (!ids.length) throw Error('Missing collateral identifier')
  for (const [, raw] of ids) {
    const digits = raw.replace(/-/g, '')
    if (
      digits !== p.pin + p.pinExt &&
      digits !== p.pin &&
      digits.replace(/^0+/, '') !== p.reid.replace(/^0+/, '')
    )
      throw Error('Collateral parcel conflict')
  }
  if (
    /\b(?:UNIT|APT|SUITE)\s+[A-Z0-9-]+\s*[,;]?\s*\(.*Property Address/i.test(text) &&
    !p.physicalAddressStreetMisc
  )
    throw Error('Unmatched collateral unit')
  // A legal unit in an exhibit can differ from the postal street number.
  for (const [, unit] of text.matchAll(/Being all of Unit ([A-Z0-9-]+) of /gi)) {
    const legalUnit = /^(\w+) SEC /.exec(p.propertyDescription)?.[1]
    if (!legalUnit || legalUnit !== unit) throw Error('Conflicting legal unit')
  }
  const printed = [
    ...text.matchAll(
      /(?:which currently has the address of|Property Address:)\s*([\s\S]{6,150}?\b(?:NC|North Carolina)\s+\d{5}(?:-\d{4})?)/gi,
    ),
  ]
  const expected = canonical(
    [p.propertyAddress1, p.physicalAddressCity, 'NC', p.physicalAddressZip].join(' '),
  )
  const lines = printed.map((m) =>
    m[1]
      .replace(/[\[(](?:Street|City)[\])]/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/ ,/g, ',')
      .trim(),
  )
  if (!lines.length || lines.some((line) => canonical(line).replace(/-\d{4}$/, '') !== expected))
    throw Error('Unverified collateral address')
  return lines[0]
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
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid note date')
  return iso
}

// Cross-check the original principal. A scan can confuse 3 and 5 even
// when the loan documents are otherwise legible. Ignore recording fees,
// later balances and maximum secured amounts.
function confirmPrincipal(flat, principal, business) {
  if (business) {
    const original = /original principal amount of .{1,250}?Dollars \(\$([\d,]+\.\d{2})\)/i.exec(flat)
    if (!original || Number(original[1].replace(/,/g, '')) !== principal)
      throw Error('Original principal conflicts with note amount')
    return
  }
  const words = /(?:owes Lender|to pay Lender) ([A-Za-z -]+?) (?:and )?(?:NO|\d{2})\/100/i.exec(
    flat,
  )?.[1]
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
  if (total + part !== Math.floor(principal)) throw Error('Written principal conflicts with OCR amount')
}

function terms(text) {
  if (
    !/DEED OF TRUST/i.test(text.slice(0, 1700)) ||
    /(?:ASSIGNMENT OF (?:A )?DEED OF TRUST|SATISFACTION OF|SUBSTITUTION OF TRUSTEE|MODIFICATION AGREEMENT)/i.test(
      text.slice(0, 1200),
    )
  )
    throw Error('Expected an original deed of trust')
  const flat = text.replace(/\s+/g, ' ')
  const note =
    /(?:promissory note (?:signed by Borrower and )?dated |Note \(as defined in this Security Instrument\) dated as of )([A-Za-z]+ \d{1,2},? \d{4})/i.exec(
      flat,
    )
  const maturity = /(?:not later than|which matures on) ([a-z]+ (?:\d{1,2}|I),? \d{4})/i.exec(flat)
  const amount = /(?:Dollars \(U\.S\. |Note Amount: )\$ *([\d,]+\.\d{2})/i.exec(flat)
  if (!amount || Number(amount[1].replace(/,/g, '')) <= 0) throw Error('Missing original note amount')
  const principal = Number(amount[1].replace(/,/g, ''))
  const business = /ASSIGNMENT OF LEASES AND RENTS/i.test(flat.slice(0, 1500))
  confirmPrincipal(flat, principal, business)
  const borrower = business
    ? /among (.{2,90}?\bLLC), a /i.exec(flat)?.[1]
    : /\([AB]\) ["#]?Borrower["']? is (.{2,180}?)(?:[,;] (?:unmarried|wife and husband|husband and wife|a single|a married)|\.? Borrower is the trustor)/i.exec(
        flat,
      )?.[1]
  const lender = business
    ? /\("Trustee"\); and (.{2,120}?), a [A-Z]+ limited liability company/i.exec(flat)?.[1]
    : /\([BC]\) ["#]?Lenders?["']? is (.{2,160}?)\.? Lender is /i.exec(flat)?.[1]
  const trustee = business
    ? /; ([^;]{2,90}?), as trustee \("Trustee"\)/i.exec(flat)?.[1]
    : /\([CD]\) ["#]?Trustees?["']? is\s+([^\n]+?)(?:\.? Trustee['’]s|\n)/i.exec(text)?.[1]
  if (!borrower || !lender || !trustee) throw Error('Unrecognized deed party clause')
  const borrowers = business ? [borrower] : borrower.split(/ AND /i)
  const min = /\bMIN:\s*([\d-]{18,20})/i.exec(flat)?.[1].replace(/-/g, '')
  if (min && !/^\d{18}$/.test(min)) throw Error('Invalid MIN')
  if (
    min &&
    Array.from(min).reduce((sum, c, i) => {
      const digit = Number(c) * (i % 2 ? 1 : 2)
      return sum + (digit > 9 ? digit - 9 : digit)
    }, 0) % 10
  )
    throw Error('Invalid MIN check digit')
  const rider = (label) => new RegExp('^' + label + ' RIDER\\s*$', 'im').test(text)
  const loan = {
    loan_amount: principal,
    note_amount: principal,
    note_date: calendar(note?.[1]),
    end_date: calendar(maturity?.[1]),
    lender_name: lender,
    trustee_name: trustee.replace(/\.$/, ''),
    borrower_count: borrowers.length,
    mers_mortgage_identification_number: min || null,
    mortgage_type: /FHA Case No\./i.test(flat) ? 'Fha' : null,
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
  }
  if (business) {
    // The commercial form does not use the residential rider checkboxes.
    if (!loan.planned_unit_development_rider_indicator)
      loan.planned_unit_development_rider_indicator = null
    if (!loan.condominium_rider_indicator) loan.condominium_rider_indicator = null
  }
  return { loan, borrowers, business }
}

export async function handler(helpers) {
  const { p, id, entity, link, request } = await context(helpers)
  const req = request('instrument')
  const q = req.multiValueQueryString
  if (req.url !== 'https://rdlxweb.guilfordcountync.gov/gis/gis_viewimage.php' || q.bookcode[0] !== 'r')
    throw Error('Wrong registry')
  const book = q.booknum[0],
    page = q.bookpage[0]
  const pages = helpers.ocr(scan(helpers.readCaptureBytes('instrument')), { engines: true })
  const { date, number } = stamp(pages, book, page)
  for (const [index, pg] of pages.entries()) {
    const expected = Number(page) + index
    if (
      !Object.values(pg).some((v) => {
        const printed = /Book\s+(\d+)\s+Page\s+(\d+)/i.exec(v.slice(0, 100))
        return printed && printed[1] === book && Number(printed[2]) === expected
      })
    )
      throw Error('Inconsistent page sequence')
  }
  const text = pages.map((pg) => pg.vision || pg.tesseract || pg.livetext).join('\n')
  const address = collateral(text, p)
  const { loan, borrowers, business } = terms(text)
  if (loan.note_date > date || loan.end_date <= loan.note_date) throw Error('Conflicting loan dates')
  await entity('parcel', { parcel_identifier: id })
  await entity(
    'deed',
    { instrument_number: number, book, page, deed_type: 'Deed of Trust' },
    'deed',
    'instrument',
  )
  await entity(
    'loan',
    {
      ...loan,
      loan_identifier: '37081:' + number,
      recording_date: date,
      property_address_as_written: address,
    },
    'loan',
    'instrument',
  )
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  for (const [i, name] of borrowers.entries()) {
    if (business) {
      await entity('company', { name, sunbiz_document_number: null }, 'company', 'instrument')
      await link('company_has_loan', 'company', 'loan')
    } else {
      const parts = name.replace(/\./g, '').split(' ').map(title)
      if (parts.length < 2 || parts.length > 5) throw Error('Unresolved borrower name')
      const person = await entity(
        'person',
        {
          first_name: parts.shift(),
          last_name: parts.pop(),
          middle_name: parts.join(' ') || null,
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'person_' + i,
        'instrument',
      )
      await link('person_has_loan', person, 'loan')
    }
  }
}
