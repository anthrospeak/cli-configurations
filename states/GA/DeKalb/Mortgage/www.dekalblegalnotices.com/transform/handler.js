const suffixes = {
  Road: 'Rd',
  Street: 'St',
  Court: 'Ct',
  Avenue: 'Ave',
  Circle: 'Cir',
  Drive: 'Dr',
  Boulevard: 'Blvd',
  Lane: 'Ln',
  Trail: 'Trl',
  Way: 'Way',
  Place: 'Pl',
  Terrace: 'Ter',
  Parkway: 'Pkwy',
  Highway: 'Hwy',
  Cove: 'Cv',
  Point: 'Pt',
  Bend: 'Bnd',
  Trace: 'Trce',
  Pass: 'Pass',
  Walk: 'Walk',
  Path: 'Path',
  Run: 'Run',
  Crossing: 'Xing',
  Square: 'Sq',
  Loop: 'Loop',
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function street(number, line, city, state, zip, plus) {
  const words = clean(line).split(' ')
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix = Object.entries(suffixes).find(([a, b]) => [clean(a), clean(b)].includes(words.at(-1)))
  if (!suffix || !number || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete address or unsupported suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || words.some((w) => /^(UNIT|APT|STE|SUITE|#)/.test(w)))
    throw Error('Ambiguous street or unit')
  return {
    street_number: String(number),
    street_name: words.join(' '),
    street_suffix_type: suffix[1],
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: clean(city),
    state_code: clean(state),
    country_code: 'US',
    postal_code: String(zip),
    plus_four_postal_code: /^\d{4}$/.test(plus) ? String(plus) : null,
    unit_identifier: null,
    route_number: null,
  }
}
function situs(a) {
  if (
    clean(a.UNIT_NO) ||
    clean(a.UNIT_TYPE) ||
    a.STATE !== 'GA' ||
    clean(a.SITEADDRESS).replace(/,/g, '') !==
      clean([a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, 'GA', a.ZIP].join(' '))
  )
    throw Error('Situs conflict or unsupported unit')
  return {
    ...street(a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, a.STATE, a.ZIP, a.ZIP_EXTENSION),
    county_name: 'DeKalb',
  }
}
function party(value, lastFirst = false) {
  const s = clean(value).replace(/\*$/, '')
  if (!s || s === 'OWNER AS CONTRACTOR') return
  if (
    /\b(LLC|L\.L\.C\.?|INC|CORP|LTD|CO|COMPANY|CORPORATION|BANK|ASSOCIATES|ENTERPRISES|PLUMBING|TRUST|LP)\b/.test(
      s,
    )
  )
    return ['company', { name: value.trim().replace(/\*$/, ''), sunbiz_document_number: null }]
  if (!/^[A-Z'-]+(?: [A-Z'-]+\.?){1,2}$/.test(s) || /\b(AND|OR|ET AL|JR|SR|II|III)\b/.test(s)) return
  const parts = s
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .split(' ')
  const last = lastFirst ? parts.shift() : parts.pop()
  return [
    'person',
    {
      first_name: parts.shift(),
      last_name: last,
      middle_name: parts.join(' ') || null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
export const config = { timeoutMs: 120000 }

// The Champion archives place narrow PDFs in clipped newspaper columns. Decode
// just the requested page's Flate stream. OCR across columns can mix loans.
// The CLI sandbox has no zlib. This reader accepts dynamic and fixed Huffman blocks
// (RFC 1950/1951), bounds the expansion and verifies the Adler checksum.
function inflate(bytes) {
  const fail = () => {
    throw Error('Unsupported or corrupt Champion content stream')
  }
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31) fail()
  const out = new Uint8Array(4 * 1024 * 1024)
  let pos = 2,
    bits = 0,
    word = 0,
    size = 0
  function read(n) {
    while (bits < n) {
      if (pos >= bytes.length - 4) fail()
      word |= bytes[pos++] << bits
      bits += 8
    }
    const val = word & ((1 << n) - 1)
    word >>>= n
    bits -= n
    return val
  }
  function alphabet(lengths) {
    const levels = Array.from({ length: 16 }, () => [])
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) levels[lengths[i]].push(i)
    const first = [0]
    for (let i = 1; i <= 15; i++) {
      first[i] = (first[i - 1] + levels[i - 1].length) * 2
      if (first[i] + levels[i].length > 1 << i) fail()
    }
    return () => {
      let code = 0
      for (let i = 1; i <= 15; i++) {
        code = code * 2 + read(1)
        const symbol = levels[i][code - first[i]]
        if (symbol !== undefined) return symbol
      }
      fail()
    }
  }
  let last
  do {
    last = read(1)
    const kind = read(2)
    let literal, distance
    if (kind === 1) {
      literal = alphabet(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = alphabet(Array(32).fill(5))
    } else if (kind === 2) {
      const n = 257 + read(5),
        d = 1 + read(5),
        h = 4 + read(4)
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const widths = []
      for (let i = 0; i < h; i++) widths[order[i]] = read(3)
      const lengthCode = alphabet(widths),
        lengths = []
      while (lengths.length < n + d) {
        const c = lengthCode()
        if (c <= 15) lengths.push(c)
        else {
          if (c === 16 && !lengths.length) fail()
          const repeat = c === 18 ? 11 + read(7) : 3 + read(c === 16 ? 2 : 3)
          for (let j = 0; j < repeat; j++) lengths.push(c === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      if (lengths.length !== n + d || !lengths[256]) fail()
      literal = alphabet(lengths.slice(0, n))
      distance = alphabet(lengths.slice(n))
    } else fail()
    while (true) {
      const c = literal()
      if (c === 256) break
      if (size >= out.length || c > 285) fail()
      if (c < 256) {
        out[size++] = c
        continue
      }
      const k = c - 257,
        extra = (k >> 2) - 1
      const len = c === 285 ? 258 : k < 8 ? k + 3 : 3 + ((4 + (k & 3)) << extra) + read(extra)
      const z = distance(),
        shift = (z >> 1) - 1
      if (z >= 30) fail()
      const back = z < 4 ? z + 1 : 1 + ((2 + (z & 1)) << shift) + read(shift)
      if (back > size || size + len > out.length) fail()
      for (let j = 0; j < len; j++) {
        out[size] = out[size - back]
        size++
      }
    }
  } while (!last)
  let a = 1,
    b = 0
  for (let i = 0; i < size; i++) {
    a = (a + out[i]) % 65521
    b = (b + a) % 65521
  }
  if (
    pos !== bytes.length - 4 ||
    a !== bytes[pos + 2] * 256 + bytes[pos + 3] ||
    b !== bytes[pos] * 256 + bytes[pos + 1]
  )
    fail()
  return out.subarray(0, size)
}

function binary(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return text
}
function printedPage(bytes, page) {
  const pdf = binary(bytes)
  const streams =
    /\/Type\/Page>>\s*endobj\s*\d+ 0 obj\s*<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g
  // These linearized issues start with page 2C. The first page's objects
  // precede the regular sequence. Verify the printed header independently.
  let m
  for (let i = 3; i <= page; i++) if (!(m = streams.exec(pdf))) throw Error('Missing PDF page')
  const start = streams.lastIndex
  const x = binary(inflate(bytes.subarray(start, start + Number(m[1]))))
  const offset = x.indexOf('/PlacedPDF')
  const header =
    x
      .slice(0, offset)
      .replace(/\/Span\s*<<.*?>>\s*BDC/g, '')
      .match(/\([^()]*\)/g)
      ?.join('')
      .replace(/[()]/g, '')
      .toUpperCase() || ''
  if (offset < 0 || !header.includes('CHAMPION LEGAL SECTION') || !header.includes('PAGE ' + page + 'C'))
    throw Error('Unexpected issue or printed page')
  // Keep baselines inside each placement's clip. The same article can occur
  // several times off-page. This layout uses seven-point Identity-H text.
  const tokens = /([-\d.]+) [-\d.]+ ([-\d.]+) re\s+W n|([-\d.]+) (Tm|Td|TD|TL)\b|T\*|<([\da-fA-F]+)>/g
  tokens.lastIndex = offset
  let low = 0,
    high = 0,
    y = 0,
    prev = 0,
    leading = 0,
    text = ''
  while ((m = tokens.exec(x))) {
    if (m[1]) {
      low = Number(m[1])
      high = low + Number(m[2])
    } else if (m[4] === 'Tm') y = Number(m[3])
    else if (m[4] === 'Td' || m[4] === 'TD') {
      y += Number(m[3]) * 7
      if (m[4] === 'TD') leading = -Number(m[3]) * 7
    } else if (m[4] === 'TL') leading = Number(m[3]) * 7
    else if (m[0] === 'T*') y -= leading
    else if (y >= low && y <= high) {
      if (Math.abs(prev - y) > 1) text += '\n'
      prev = y
      for (let i = 0; i < m[5].length; i += 4) {
        const n = parseInt(m[5].slice(i, i + 4), 16)
        text += n >= 3 && n <= 97 ? String.fromCharCode(n + 29) : '?'
      }
    }
  }
  return text
}
function dateOf(raw) {
  if (!raw) return null
  const [month, day, year] = raw.replace(',', '').split(/[ /]/)
  const n =
    Number(month) ||
    'january february march april may june july august september october november december'
      .split(' ')
      .indexOf(month.toLowerCase()) + 1
  const value = year + '-' + String(n).padStart(2, '0') + '-' + day.padStart(2, '0')
  if (new Date(value).toISOString().slice(0, 10) !== value) throw Error('Invalid notice date')
  return value
}
function collateral(text, id, a) {
  const parcels = Array.from(text.matchAll(/\b(\d{2})[ -](\d{3})[ -](\d{2})[ -](\d{3})\b/g), (m) =>
    m.slice(1).join(' '),
  )
  if (
    !parcels.length ||
    parcels.some((p) => p !== id) ||
    !/\bparcel(?: id| no\.| number)?(?: no\.)?[: ]+\d{2}[- ]\d{3}/i.test(text)
  )
    throw Error('Missing or conflicting notice parcel')
  const suffix = Object.entries(suffixes).find(([, short]) => short === a.street_suffix_type)
  const line = [
    a.street_pre_directional_text,
    a.street_name,
    '(?:' + suffix.join('|') + ')',
    a.street_post_directional_text,
  ]
    .filter(Boolean)
    .join(' ')
  if (!/^[A-Z '-]+$/.test(a.street_name) || !/^\d+$/.test(a.street_number))
    throw Error('Unsupported situs')
  const pattern = new RegExp(
    '\\b(\\d+) ' + line + '[.,; ]+(' + a.city_name + ')[, ]+(?:GA|GEORGIA)[, ]+(\\d{5})\\b',
    'gi',
  )
  const hits = Array.from(text.matchAll(pattern))
  if (!hits.length || hits.some((m) => m[1] !== a.street_number || m[3] !== a.postal_code))
    throw Error('No matching full collateral address')
  // A second street declaration or a unit cannot be silently ignored.
  for (const m of text.matchAll(/(?:known as|address:)\s*(?:no\.\s*)?(\d+)\s+([^,;]{1,70})/gi)) {
    if (
      m[1] !== a.street_number ||
      !new RegExp('^' + line + '\\b', 'i').test(m[2]) ||
      /(?:\b(?:UNIT|APT|SUITE)\b|#)/i.test(m[2])
    )
      throw Error('Conflicting collateral declaration')
  }
  return hits.find((m) => !m[0].includes(';'))?.[0] || hits[0][0]
}
function readNotice(bytes, selector, id, address) {
  const [, pageNumber, notice, book, page] = selector
  const raw = printedPage(bytes, Number(pageNumber))
  const pieces = raw.split(/\n(?=\d{3}-\d{6}\s)/)
  const matches = pieces.filter((t) => t.startsWith(notice + ' '))
  if (matches.length !== 1) throw Error('Missing or ambiguous Champion notice')
  const text = matches[0].replace(/([a-z])-\n(?=[a-z])/gi, '$1').replace(/\s+/g, ' ')
  if (
    !/NOTICE OF SALE UNDER POWER/i.test(text) ||
    !/DEKALB COUNTY|COUNTY OF DEKALB/i.test(text) ||
    !/Security Deed/i.test(text) ||
    /\?/.test(text.slice(0, 360))
  )
    throw Error('Unsupported notice')
  if (
    (text.match(/NOTICE OF SALE UNDER POWER/gi) || []).length !== 1 ||
    /\b(?:condominium unit|apartment no|unit no|suite no)\b/i.test(text)
  )
    throw Error('Multiple notices or unit-qualified collateral')
  const written = collateral(text, id, address)
  // Keep later assignments, legal-description references and sale dates out of the original recording.
  const deed =
    /\brecorded(?: on ([A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2}\/\d{1,2}\/\d{4}))?,? in Deed Book (\d+)(?:,| at)? Page (\d+)\b/i.exec(
      text,
    )
  if (!deed || deed[2] !== book || deed[3] !== page || deed.index > 800)
    throw Error('Security deed recording mismatch')
  const prefix = text.slice(0, deed.index)
  const dated = /\bdated ([A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2}\/\d{1,2}\/\d{4})/i.exec(prefix)
  if (!dated) throw Error('Missing deed date')
  dateOf(dated[1])
  const terms = text
    .slice(deed.index + deed[0].length)
    .split(/(?:public outcry|the holder thereof|the undersigned will)/i)[0]
  const principal =
    /\bnote\b[^$]{0,130}?\b(?:original principal amount|amount) of [^$]{0,140}\$\s*([\d,]+\.\d{2})\b/i.exec(
      terms,
    )
  if (!principal || /outstanding|remaining balance|unpaid|modification/i.test(principal[0]))
    throw Error('Original principal not established')
  const amount = Number(principal[1].replace(/,/g, ''))
  if (!(amount > 0)) throw Error('Invalid principal')
  const noteDate =
    /\bnote dated ([a-z]+ \d{1,2}, \d{4}|\d{1,2}\/\d{1,2}\/\d{4})/i.exec(terms)?.[1] ||
    (/\bnote of even date/i.test(terms) ? dated[1] : null)
  const parties = prefix
    .replace(/\+\+|\s*\("(?:Grantor|Grantee)"\)/gi, '')
    .match(/(?:executed by|given by|from) (.{2,140}?) to (.{2,180}?)(?:,? dated |,? $)/i)
  if (!parties) throw Error('Unrecognized security deed parties')
  const lender = parties[2]
    .replace(/^.*?\bnominee for /i, '')
    .replace(/ its successors and assigns$/i, '')
    .replace(/,$/, '')
  if (!/\b(?:bank|mortgage|lending|corp(?:oration)?|inc|llc|finance|credit union)\b/i.test(lender))
    throw Error('Unsupported lender form')
  const grantors = parties[1].split(/ and /i).map((s) => party(s))
  if (!lender || grantors.some((g) => !g)) throw Error('Unsupported notice parties')
  // Book/page is the only published local recording reference in this form.
  // A security deed execution date alone does not establish closing or note date.
  return {
    grantors,
    deed: { book: deed[2], page: deed[3], deed_type: 'Security Deed' },
    loan: {
      loan_identifier: '13089:' + deed[2] + '/' + deed[3],
      recording_date: dateOf(deed[1]),
      note_date: dateOf(noteDate),
      property_address_as_written: written,
      lender_name: lender,
      note_amount: amount,
      loan_amount: amount,
      borrower_count: null,
      loan_closing_date: null,
      end_date: null,
      lien_priority_type: null,
      loan_purpose_type: null,
      mortgage_type: null,
      note_rate_percent: null,
      occupancy: null,
      prepayment_penalty_indicator: null,
      mers_mortgage_identification_number: null,
      loan_term_months: null,
      interest_rate_type: null,
      trustee_name: null,
      condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
    },
  }
}
export async function handler({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  for (const c of input.captures.captures) {
    const key = c.name.startsWith('issue-') ? 'issue' : c.name
    if (requests[key]) throw Error('Duplicate source')
    requests[key] = c.request
    await writeJson('source_http_request_' + key, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', 'source_http_request_' + key, doc)
  }
  const id = /^PARCELID='(\d\d \d{3} \d\d \d{3})'$/.exec(
    requests.situs.multiValueQueryString.where[0],
  )?.[1]
  if (!id) throw Error('Missing parcel filter')
  async function rows(key, field) {
    const data = JSON.parse(await readCapture(key))
    if (
      !Array.isArray(data.features) ||
      data.error ||
      data.exceededTransferLimit ||
      data.features.some((f) => f.attributes[field] !== id) ||
      requests[key].multiValueQueryString.where[0] !== field + "='" + id + "'"
    )
      throw Error('Incomplete or conflicting ' + key)
    return data.features.map((f) => f.attributes)
  }
  const [a, ...others] = await rows('situs', 'PARCELID')
  if (!a || others.length) throw Error('Expected one DeKalb parcel')
  const address = situs(a)
  await entity('normalized_address', 'normalized_address', address, 'situs')
  const name = input.captures.captures.find((c) => c.name.startsWith('issue-'))?.name
  const selector = /^issue-(\d{1,3})-(420-\d{6})-(\d+)-(\d+)$/.exec(name)
  if (
    !selector ||
    !/^https:\/\/www\.dekalblegalnotices\.com\/wp-content\/uploads\//.test(requests.issue.url)
  )
    throw Error('Missing Champion capture')
  const { grantors, deed, loan } = readNotice(readCaptureBytes(name), selector, id, address)
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'situs')
  await entity('loan', 'loan', loan, 'issue')
  await entity('deed', 'deed', deed, 'issue')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const [i, [type, value]] of grantors.entries()) {
    const key = type + '_grantor_' + i
    await entity(type, key, value, 'issue')
    await link(type + '_has_loan', key, 'loan')
  }
  await entity(
    'company',
    'company_lender',
    { name: loan.lender_name, sunbiz_document_number: null },
    'issue',
  )
  await link('company_has_loan', 'company_lender', 'loan')
}
