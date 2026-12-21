// Volusia Clerk recording details and public redacted PDF. Florida form and
// address vocabulary adapted from the Lake County mortgage transform.
import { load } from 'cheerio'

var MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
]
var DATE = String.raw`([A-Za-z]{3,10}\.?\s*\d{1,2}\s*[,.]?\s*\d{4})`
function luhn(digits) {
  let total = 0
  ;[...digits].reverse().forEach((c, k) => {
    let d = Number(c)
    if (k % 2) {
      d *= 2
      if (d > 9) d -= 9
    }
    total += d
  })
  return total % 10 === 0
}

function parseDate(value) {
  const m = /^([a-z]+)\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})$/i.exec(value || '')
  if (!m) return null
  const month = MONTHS.findIndex(
    (name) => name === m[1].toUpperCase() || name.slice(0, 3) === m[1].toUpperCase(),
  )
  if (month < 0) return null
  const date = [m[3], String(month + 1).padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    ? date
    : null
}

// Only an unreadable situs may be checked against another OCR engine.
// Require one explicitly labelled collateral address. Preserve units and directionals.
function situs(text, unit) {
  const addresses = new Map()
  const pattern =
    /(?:\bwhich (?:currently )?has the address of\s*,?|\bthe premises located at\s*:|\bproperty address\s*[:#]|\b(?:real property or its )?address is commonly known as)\s*(\d.{5,180}?\b(?:FL\.?|Florida)\s*,?\s*\d{5}(?:-\d{4})?)(?!\d)/gi
  for (const m of text.matchAll(pattern)) {
    const value = m[1]
      .replace(/[\[({|]\s*(?:Street|Steet|City|State|Zip Code)\s*[\])}|lI]/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .trim()
    // Some forms include the county between city and state. Preserve
    // the printed text on the loan and parse only the city as the city.
    const parsed = value.replace(
      /(,\s*[A-Za-z .'-]+),\s*Volusia(?: County)?,(?=\s*(?:Florida|FL)\b)/i,
      '$1,',
    )
    const unitMatch = /\s+(\d+[A-Z]?),\s*[A-Z .'-]+,\s*(?:Florida|FL)\b/i.exec(parsed)
    const street =
      unit &&
      unitMatch &&
      unitMatch[1] === unit &&
      !UNIT.test(parsed.slice(0, unitMatch.index).split(/\s+/).at(-1))
        ? parsed.slice(0, unitMatch.index) + ' UNIT' + parsed.slice(unitMatch.index)
        : parsed
    const address = toAddress(street)
    if (!address) return null
    if (unit && unit !== address.unit_identifier) return { reason: 'UNIT_MISMATCH' }
    if (
      !address.street_name ||
      !address.street_number ||
      !address.city_name ||
      address.state_code !== 'FL' ||
      !address.postal_code ||
      !/[A-Z]/.test(address.street_name) ||
      !/^[A-Z][A-Z '-]*$/.test(address.city_name) ||
      !/^[1-9]/.test(address.street_number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(address.street_name) ||
      /\b(?:UNKNOWN|UNASSIGNED|TBD|REDACTED|PO BOX|NO ADDRESS)\b/.test(address.street_name) ||
      (address.unit_identifier && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(address.unit_identifier))
    )
      return null
    // A damaged suffix can silently become part of the street name. For
    // suffixless streets require a numbered route or a second occurrence
    // of the printed address in the document. Never guess the missing suffix.
    if (
      !address.street_suffix_type &&
      !/^(?:(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY)|CR|SR|US) \d+[A-Z]?$/.test(
        address.street_name,
      )
    ) {
      const words = (s) =>
        s
          .toUpperCase()
          .replace(/[^A-Z0-9-]+/g, ' ')
          .trim()
      if (words(text).split(words(value)).length < 3)
        return null
    }
    addresses.set(JSON.stringify(address), { address, value })
  }
  if (addresses.size > 1) return { reason: 'CONFLICTING_SITUS' }
  return [...addresses.values()][0]
}

function situsOf(pages, full, unit) {
  const primary = situs(full, unit)
  if (primary) return primary
  const valid = new Map()
  for (const engine of ['livetext', 'tesseract']) {
    const text = pages.map((p) => p[engine] || '').join(' ')
    const reading = situs(text.replace(/\s+/g, ' '), unit)
    if (reading?.reason) return reading
    if (reading) valid.set(JSON.stringify(reading.address), reading)
  }
  if (!valid.size) return { reason: 'UNREADABLE_SITUS' }
  if (valid.size > 1) return { reason: 'CONFLICTING_SITUS' }
  return [...valid.values()][0]
}

var PARCEL_LABELS = [
  String.raw`A\.?\s?P\.?\s?N\.?\s*\/\s*Tax\s*I\.?D\.?`,
  String.raw`A\.?\s?P\.?\s?N\.?`,
  String.raw`Assessor'?s?\s+Parcel\s*(?:No\.?|Number|#|I\.?D\.?)`,
  String.raw`Tax\s*\/?\s*Parcel\s*(?:I\.?D\.?)?\s*(?:No\.?|Number\(?s?\)?|#)?`,
  String.raw`Parcel\s*(?:I\.?D\.?|Identification)\s*(?:No\.?|Number\s*\(?s?\)?|#)?`,
  String.raw`Tax\s+Account\s+Number\(?s?\)?(?:\s+of\s+Real\s+Property)?`,
  String.raw`Tax\s+I\.?D\.?\s+or\s+PIN\s*#?`,
  String.raw`Folio`,
  String.raw`(?:Property|Folio)\s*(?:I\.?D\.?|No\.?|Number)`,
  String.raw`(?:Real Property\s+)?tax identification number is`,
  String.raw`\bRE\s?#`,
  String.raw`\bPIN\b`,
].map(
  (label) =>
    new RegExp(
      String.raw`(?:^|[^A-Za-z])(?:` + label + String.raw`)\s*[#;:.]?\s*[#:]?\s*(.*)`,
      'i',
    ),
)
function parcelIds(text) {
  // OCR sometimes renders a single group separator as two dash glyphs.
  // Keep every alphanumeric character and validate separator positions below.
  text = text.replace(/[-‐‑‒–—−]+/g, '-')
  const ids = new Set()
  for (const label of PARCEL_LABELS) {
    for (const line of text.split('\n')) {
      const match = label.exec(line)
      if (!match) continue
      const folio = /^(\d{4}-?[A-Z0-9]{2}-?[A-Z0-9]{2}-?[A-Z0-9]{4})(?![A-Z0-9-])/i.exec(match[1])
      if (folio) ids.add(folio[1].replace(/-/g, '').toUpperCase())
    }
  }
  return ids
}
const STATES = { FLORIDA: 'FL' }
const CODES = new Set(['FL'])
var DIRECTIONS = {
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  NW: 'NW',
  SE: 'SE',
  SW: 'SW',
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
var SUFFIX_CODES = new Set(
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  ),
)
var SUFFIX_WORDS = {
  ALLEY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BEND: 'Bnd',
  BLUFF: 'Blf',
  BOULEVARD: 'Blvd',
  BRANCH: 'Br',
  BRIDGE: 'Brg',
  BROOK: 'Brk',
  BYPASS: 'Byp',
  CANYON: 'Cyn',
  CAUSEWAY: 'Cswy',
  CENTER: 'Ctr',
  CIRCLE: 'Cir',
  CLIFF: 'Clf',
  CLUB: 'Clb',
  COMMON: 'Cmn',
  CORNER: 'Cor',
  COURSE: 'Crse',
  COURT: 'Ct',
  COURTS: 'Cts',
  COVE: 'Cv',
  CREEK: 'Crk',
  CRESCENT: 'Cres',
  CREST: 'Crst',
  CROSSING: 'Xing',
  CROSSROAD: 'Xrd',
  CURVE: 'Curv',
  DALE: 'Dl',
  DRIVE: 'Dr',
  ESTATE: 'Est',
  ESTATES: 'Ests',
  EXPRESSWAY: 'Expy',
  EXTENSION: 'Ext',
  FALLS: 'Fls',
  FERRY: 'Fry',
  FIELD: 'Fld',
  FIELDS: 'Flds',
  FLAT: 'Flt',
  FLATS: 'Flts',
  FOREST: 'Frst',
  FORGE: 'Frg',
  FORK: 'Frk',
  FORT: 'Ft',
  FREEWAY: 'Fwy',
  GARDEN: 'Gdn',
  GARDENS: 'Gdns',
  GATEWAY: 'Gtwy',
  GLEN: 'Gln',
  GREEN: 'Grn',
  GROVE: 'Grv',
  HARBOR: 'Hbr',
  HAVEN: 'Hvn',
  HEIGHTS: 'Hts',
  HIGHWAY: 'Hwy',
  HILL: 'Hl',
  HILLS: 'Hls',
  HOLLOW: 'Holw',
  INLET: 'Inlt',
  ISLAND: 'Is',
  JUNCTION: 'Jct',
  KEY: 'Ky',
  KNOLL: 'Knl',
  LAKE: 'Lk',
  LAKES: 'Lks',
  LANDING: 'Lndg',
  LANE: 'Ln',
  LODGE: 'Ldg',
  MANOR: 'Mnr',
  MEADOW: 'Mdw',
  MEADOWS: 'Mdws',
  MILL: 'Ml',
  MOUNT: 'Mt',
  MOUNTAIN: 'Mtn',
  ORCHARD: 'Orch',
  PARKWAY: 'Pkwy',
  PASSAGE: 'Psge',
  PINES: 'Pnes',
  PLACE: 'Pl',
  PLAIN: 'Pln',
  PLAINS: 'Plns',
  PLAZA: 'Plz',
  POINT: 'Pt',
  POINTE: 'Pt',
  PORT: 'Prt',
  PRAIRIE: 'Pr',
  RANCH: 'Rnch',
  RAPIDS: 'Rpds',
  REST: 'Rst',
  RIDGE: 'Rdg',
  RIVER: 'Riv',
  ROAD: 'Rd',
  ROUTE: 'Rte',
  SHOAL: 'Shl',
  SHORE: 'Shr',
  SHORES: 'Shrs',
  SKYWAY: 'Skwy',
  SPRING: 'Spg',
  SPRINGS: 'Spgs',
  SQUARE: 'Sq',
  STATION: 'Sta',
  STREAM: 'Strm',
  STREET: 'St',
  SUMMIT: 'Smt',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  TRAILER: 'Trlr',
  TUNNEL: 'Tunl',
  TURNPIKE: 'Tpke',
  VALLEY: 'Vly',
  VIEW: 'Vw',
  VILLAGE: 'Vlg',
  VILLE: 'Vl',
  VISTA: 'Vis',
  WY: 'Way',
}
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase()
  const code = w.charAt(0) + w.slice(1).toLowerCase()
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null)
}
var UNIT = /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)\.?$/i
function toAddress(printed) {
  const tokens = (printed ?? '')
    .toUpperCase()
    .replace(/#(?=[A-Z0-9])/g, '# ')
    .replace(/,/g, ' , ')
    .split(/\s+/)
    .filter(Boolean)
  let postal = null
  let plus = null
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(tokens.at(-1) ?? '')
  if (zip) {
    tokens.pop()
    postal = zip[1]
    plus = zip[2] ?? null
  }
  while (tokens.at(-1) === ',') tokens.pop()
  let state = null
  for (const n of [3, 2, 1]) {
    const words = tokens.slice(-n).join(' ').replace(/\./g, '')
    const code = STATES[words] ?? (n === 1 && CODES.has(words) ? words : null)
    if (tokens.length > n && code) {
      state = code
      tokens.splice(-n)
      break
    }
  }
  while (tokens.at(-1) === ',') tokens.pop()
  const comma = tokens.lastIndexOf(',')
  let street = comma > 0 ? tokens.slice(0, comma) : tokens
  let city = comma > 0 ? tokens.slice(comma + 1) : []
  if (comma < 0) {
    const at = street.findLastIndex((t, i) => i > 1 && suffixOf(t))
    const after = at > 0 && (DIRECTIONS[street[at + 1]] ? at + 2 : at + 1)
    const end = after && UNIT.test(street[after] ?? '') && street[after + 1] ? after + 2 : after
    if (end) {
      city = street.slice(end)
      street = street.slice(0, end)
    }
  }
  street = street.filter((t) => t !== ',')
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(street[0] ?? '') ? street.shift() : null
  let unit = null
  const marker = street.findIndex((t, i) => i > 0 && UNIT.test(t))
  if (marker === 0) return null
  if (marker > 0 && street[marker + 1]) {
    unit = street.slice(marker + 1).join(' ')
    street = street.slice(0, marker)
  }
  if (marker >= 0 && !unit) return null
  let post = null
  if (street.length > 2 && DIRECTIONS[street.at(-1)] && suffixOf(street.at(-2)))
    post = DIRECTIONS[street.pop()]
  let suffix = null
  if (street.length > 1 && suffixOf(street.at(-1))) suffix = suffixOf(street.pop())
  let pre = null
  if (street.length > 1 && DIRECTIONS[street[0]]) pre = DIRECTIONS[street.shift()]
  if (
    !unit &&
    street.length > 2 &&
    suffixOf(street.at(-2)) &&
    /^\d+[A-Z]?$/.test(street.at(-1)) &&
    !/^(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY) /.test(street.join(' '))
  )
    return null
  const name = street.join(' ')
  const cityName = city.join(' ').replace(/\./g, '').replace(/\s+/g, ' ').trim()
  const address = {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name || null,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: cityName || null,
    state_code: state,
    postal_code: postal,
    plus_four_postal_code: plus,
    country_code: 'US',
  }
  address.county_name = 'Volusia'
  return address
}
var config = { timeoutMs: 3e5 }
async function handler({
  input,
  reject,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures?.captures
  if (
    !Array.isArray(captures) ||
    captures.length !== 2 ||
    !input.capture_documents?.mortgage ||
    !input.capture_documents?.document
  )
    return reject('MISSING_MORTGAGE_CAPTURES')
  const detailRequest = captures.find((c) => c?.name === 'mortgage')?.request
  const pdfRequest = captures.find((c) => c?.name === 'document')?.request
  if (!detailRequest || !pdfRequest) return reject('MISSING_SOURCE_REQUEST')
  const $ = load(await readCapture('mortgage'))
  const fields = [
    'instr', 'Date', 'Book', 'ORPage', 'lbl_numPages', 'DocType', 'DocStatus',
    'legal', 'parcel', 'finance',
  ]
  for (const id of fields) {
    if ($('[id="' + id + '"]').length !== 1) return reject('INVALID_CLERK_FIELD')
  }
  const field = (id) => $('[id="' + id + '"]').text().trim()
  const instrumentNumber = field('instr')
  const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(field('Date'))
  const book = field('Book'),
    firstPage = field('ORPage')
  const count = field('lbl_numPages')
  const token = detailRequest?.multiValueQueryString?.ID
  if (
    !/^\d{10}$/.test(instrumentNumber) ||
    input.captures.request_identifier !== instrumentNumber ||
    field('DocType') !== 'MORTGAGE' ||
    field('DocStatus') !== 'VERIFIED' ||
    !date ||
    !/^\d+$/.test(book) ||
    !/^\d+$/.test(firstPage) ||
    !/^[1-9]\d?$/.test(count) ||
    detailRequest?.method !== 'GET' ||
    detailRequest.url !== 'https://app02.clerk.org/or_m/view_details.aspx' ||
    !Array.isArray(token) ||
    token.length !== 1 ||
    !/^[a-f0-9]+$/i.test(token[0]) ||
    $('#form1').attr('action') !== './view_details.aspx?ID=' + token[0] ||
    pdfRequest?.method !== 'GET' ||
    pdfRequest.url !== 'https://app02.clerk.org/or_m/load_Redact.aspx' ||
    pdfRequest.multiValueQueryString
  )
    return reject('INVALID_MORTGAGE_IDENTITY')
  const recordDate = date[3] + '-' + date[1] + '-' + date[2]
  if (
    !Number.isFinite(Date.parse(recordDate)) ||
    new Date(recordDate).toISOString().slice(0, 10) !== recordDate
  )
    return reject('INVALID_RECORDING_DATE')
  const bytes = readCaptureBytes('document')
  if (bytes.subarray(0, 5).toString() !== '%PDF-') return reject('INVALID_MORTGAGE_PDF')
  const pages = ocr(bytes, { engines: true, pages: 4 })
  if (pages.length !== Math.min(4, Number(count)))
    return reject('PDF_PAGE_COUNT_MISMATCH')
  const texts = pages.map((p) => p.vision || p.tesseract || p.livetext || '')
  const stamp =
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\s+\d{1,2}:\d{2}(?::\d{2})?\s*[AP]M\s+Instrument\s*#\s*(\d+)\s+#\s*1\s+Book:\s*(\d+)\s+Page:\s*(\d+)\b/i.exec(
      texts[0].slice(0, 400),
    )
  if (
    !stamp ||
    stamp[4] !== instrumentNumber ||
    stamp[5] !== book ||
    stamp[6] !== firstPage ||
    [stamp[3], stamp[1].padStart(2, '0'), stamp[2].padStart(2, '0')].join('-') !== recordDate
  )
    return reject('RECORDING_STAMP_MISMATCH')
  for (const text of texts.slice(1)) {
    const pageId = /^\s*Instrument\s*#\s*(\d{10})\b/i.exec(text)?.[1]
    if (pageId && pageId !== instrumentNumber) return reject('CONFLICTING_INSTRUMENT')
  }
  if (!/^\s*(?:(?:FLORIDA|PARTIAL CLAIMS)\s+)?MORTGAGE\s*$/im.test(texts[0]))
    return reject('MISSING_MORTGAGE_TITLE')
  const opening = texts.slice(0, 4).join('\n')
  const flat = opening.replace(/\s+/g, ' ')
  const full = texts.join(' ').replace(/\s+/g, ' ')
  const riders = texts.slice(3).join(' ').replace(/\s+/g, ' ')
  const unit = /^\s*(?:UNIT|APT|APARTMENT)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/i.exec(
    field('legal'),
  )?.[1]
  const property = situsOf(pages, full, unit)
  if (property.reason) return reject(property.reason)
  const { address, value } = property
  const parcels = parcelIds(opening)
  if (parcels.size > 1) return reject('CONFLICTING_PARCEL_IDS')
  const parcel = [...parcels][0]
  const indexed = field('parcel').toUpperCase().replace(/-/g, '')
  if (parcel && indexed && indexed !== parcel) return reject('PARCEL_IDENTIFIER_MISMATCH')
  const note = new RegExp(String.raw`\b(?:promissory )?note,?\s+(?:is )?dated\s+` + DATE, 'i').exec(
    flat,
  )
  const sameDay = /note dated the same date as this Security Instrument/i.test(flat)
  const instrumentDate =
    sameDay &&
    new RegExp(
      String.raw`\bTHIS SUBORDINATE MORTGAGE\s*\(.{1,35}?\) is given on\s+` + DATE,
      'i',
    ).exec(flat)
  const noteDate = parseDate(note?.[1] || instrumentDate?.[1])
  const maturity = new RegExp(
    String.raw`(?:in full (?:not )?later than|maturity date (?:is|shall be)|matures on|due and payable on)\s+` +
      DATE,
    'i',
  ).exec(flat)
  const end = parseDate(maturity?.[1])
  if ((noteDate && noteDate > recordDate) || (end && end <= (noteDate || recordDate)))
    return reject('INCONSISTENT_MORTGAGE_DATES')
  const credit = /line of credit|credit line|maximum lien|credit agreement|revolving credit/i.test(
    flat,
  )
  // Read the principal from the note clause, never from stamps or index data.
  const amounts = new Set()
  for (const m of flat.matchAll(
    /(?:to pay(?: [^$]{1,120})? Lender|principal (?:sum|amount) of|note amount)\b[^$]{0,220}\$\s*((?:\d{1,3}(?:,\s*\d{3})+|\d+)\.\s*\d{2})(?!\d)/gi,
  ))
    amounts.add(Number(m[1].replace(/[,\s]/g, '')))
  const amount = [...amounts][0]
  if (credit) return reject('CREDIT_LIMIT_NOT_PRINCIPAL')
  if (amounts.size > 1) return reject('CONFLICTING_PRINCIPAL')
  if (!Number.isFinite(amount) || amount <= 0)
    return reject('UNREADABLE_PRINCIPAL')
  const finance = field('finance')
  if (
    finance &&
    (!/^\$[\d,]+\.\d{2}$/.test(finance) || Number(finance.replace(/[$,]/g, '')) !== amount)
  )
    return reject('PRINCIPAL_MISMATCH')
  const min = /\bMIN\s*[:#]?\s*(\d[\d -]{16,25}\d)\b/i.exec(flat)?.[1].replace(/\D/g, '')
  const term =
    /\b(?:term of (?:the |this )?(?:loan|note) (?:is |shall be )?|loan term:\s*)(\d{1,3}) (months?|years?)\b/i.exec(
      flat,
    )
  const loan = {
    loan_identifier: '12127:' + instrumentNumber,
    recording_date: recordDate,
    loan_amount: amount,
    note_amount: note || sameDay ? amount : null,
    note_date: noteDate,
    end_date: end,
    loan_closing_date: null,
    loan_term_months:
      term && Number(term[1]) ? Number(term[1]) * (/year/i.test(term[2]) ? 12 : 1) : null,
    property_address_as_written: value,
    mers_mortgage_identification_number: min?.length === 18 && luhn(min) ? min : null,
    mortgage_type: /\bFHA Case (?:No|Number|#)\.?\s*:?\s*\d/i.test(flat)
      ? 'Fha'
      : /\bVA Case (?:No|Number|#)\.?\s*:?\s*\d/i.test(flat)
        ? 'Va'
        : /\bUSDA (?:guaranteed|rural development) loan\b/i.test(flat)
          ? 'UsdaRuralDevelopment'
          : null,
    loan_purpose_type: /\bthis is a purchase money mortgage\b/i.test(flat) ? 'Purchase' : null,
    lien_priority_type: /\bthis mortgage is a first lien\b/i.test(flat)
      ? 'FirstLien'
      : /\bthis mortgage is a second lien\b/i.test(flat)
        ? 'SecondLien'
        : null,
    borrower_count: null,
    lender_name: null,
    trustee_name: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    note_rate_percent: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    interest_rate_type: /\bthis is a fixed rate loan\b/i.test(flat) ? 'Fixed' : null,
  }
  function parties(label) {
    return $(label === 'Grantee:' ? '#revNames' : '#dirName')
      .contents()
      .toArray()
      .filter((el) => el.type === 'text')
      .map((el) => $(el).text().trim())
      .filter(Boolean)
  }
  const grantees = parties('Grantee:').filter(
    (s) => s && !/\bMERS\b|MORTGAGE ELECTRONIC REGISTRATION/i.test(s),
  )
  const wordsOf = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const lender = /\bLender["”]?\s+is\s+(.{3,110}?)(?:\.?\s+Lender is|,?\s+(?:an?|whose)\s+)/i.exec(
    flat,
  )
  if (lender && grantees.length === 1 && wordsOf(lender[1]) === wordsOf(grantees[0]))
    loan.lender_name = grantees[0]
  const governmentLender =
    /This Security Instrument is given to the (Secretary of Housing and Urban Development),/i.exec(
      flat,
    )?.[1]
  if (
    governmentLender &&
    grantees.length === 1 &&
    wordsOf(governmentLender) === wordsOf(grantees[0])
  )
    loan.lender_name = grantees[0]
  const borrower =
    /\bBorrower["”]?\s+is\s+(.{2,250}?)(?:,?\s+currently residing|\.?\s+Borrower is the mortgagor)/i.exec(
      flat,
    )?.[1]
  const grantors = [...new Set(parties('Grantor:'))]
  if (
    borrower &&
    grantors.length &&
    grantors.every((name) => {
      const [last, first, middle, extra] = name.split(' ')
      return (
        first &&
        !extra &&
        wordsOf(borrower).includes(wordsOf([first, middle, last].filter(Boolean).join(' ')))
      )
    }) &&
    borrower.split(/\s+and\s+/i).length === grantors.length
  )
    loan.borrower_count = grantors.length
  if (
    /\badjustable rate rider (?:is|to)|\bthis (?:fixed\s*\/\s*)?adjustable rate rider\b/i.test(
      riders,
    )
  ) {
    loan.interest_rate_type = 'Adjustable'
  }
  const initial = full.match(
    /\binitial (?:fixed )?interest rate of\s*(\d{1,2})\s*\.\s*(\d{1,5})\s*%/i,
  )
  if (initial) loan.note_rate_percent = Number(initial[1] + '.' + initial[2])
  if (
    /\b(?:planned unit development|PUD) rider (?:is|to)|\bthis (?:planned unit development|PUD) rider\b/i.test(
      riders,
    )
  )
    loan.planned_unit_development_rider_indicator = true
  if (/\b(?:this condominium rider|condominium rider is made)\b/i.test(riders))
    loan.condominium_rider_indicator = true
  if (/\bthis second home rider\b/i.test(riders)) loan.occupancy = 'SecondHome'
  await writeJson('loan', loan)
  await writeJson('normalized_address', address)
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  async function source(name, request) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request)
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const detail = await source('mortgage', detailRequest)
  const pdf = await source('document', pdfRequest)
  if (
    loan.lender_name &&
    /\b(?:BANK|CREDIT UNION|MORTGAGE|LENDING|INC|LLC|CORP|CORPORATION)\b/i.test(loan.lender_name)
  ) {
    await writeJson('company', { name: loan.lender_name, sunbiz_document_number: null })
    await link('company_has_loan', 'company', 'loan')
    await link('company_has_source_http_request', 'company', pdf)
  }
  await writeJson('deed', {
    deed_type: 'Mortgage',
    instrument_number: instrumentNumber,
    book,
    page: firstPage,
  })
  await link('deed_has_source_http_request', 'deed', pdf)
  await link('loan_has_deed', 'loan', 'deed')
  await link('deed_has_source_http_request', 'deed', detail)
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_source_http_request', 'loan', detail)
  await link('loan_has_source_http_request', 'loan', pdf)
  await link('normalized_address_has_source_http_request', 'normalized_address', pdf)
  if (parcel) {
    await writeJson('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
    await link('parcel_has_source_http_request', 'parcel', pdf)
  }
}
export { config, handler }
