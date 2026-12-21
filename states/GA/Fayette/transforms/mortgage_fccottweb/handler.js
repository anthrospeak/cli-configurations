const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => text(v).toUpperCase()
const streetKey = (v) =>
  upper(v)
    .replace(/\./g, '')
    .replace(
      /\b(ROAD|LANE|DRIVE|WY|TRAIL|COURT|STREET|AVENUE|TRACE)$/,
      (x) =>
        ({
          ROAD: 'RD',
          LANE: 'LN',
          DRIVE: 'DR',
          WY: 'WAY',
          TRAIL: 'TRL',
          COURT: 'CT',
          STREET: 'ST',
          AVENUE: 'AVE',
          TRACE: 'TRCE',
        })[x],
    )

function address(line) {
  const parts = streetKey(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'
      .split(' ')
      .find((v) => upper(v) === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(UNIT|STE|APT|SUITE)\b|#/.test(upper(line)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|NOT ASSIGNED|NO ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX)\b/.test(
      upper(line),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Fayette',
  }
}

function person(first, last, middle = null) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[ '-])([a-z])/g, (v) => v.toUpperCase())
  return {
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
    birth_date: null,
    suffix_name: null,
    prefix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function date(raw) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const month = parts
    ? +parts[1]
    : 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(upper(raw).slice(0, 3)) +
      1
  const day = parts ? +parts[2] : Number(raw.match(/\d+/)[0])
  const iso =
    raw.slice(-4) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
  if (!Number.isFinite(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso))
    throw invalidSourceRecord;
  return iso
}

function unique(values, label) {
  const items = [...new Set(values)]
  if (items.length !== 1) throw Error('Missing or conflicting ' + label)
  return items[0]
}
function digits(raw) {
  if (!/^([0-9]{1,3}(?:[.,;]\d{3})+|\d+)[.:]\d{2}$/.test(raw)) throw Error('Unclear dollar amount')
  return Number(raw.replace(/\D/g, ''))
}
function spelled(raw) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let amount = 0,
    part = 0
  for (const word of upper(raw)
    .replace(/^I (?=[A-Z])/, '')
    .replace(/(HUNDRED|THOUSAND|MILLION)(?=[A-Z])/g, '$1 ')
    .replace(
      /\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g,
      '$1 $2',
    )
    .split(/[- ]+/)) {
    if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += tens.indexOf(word) * 10
    else if (word === 'HUNDRED') part *= 100
    else if (word === 'THOUSAND' || word === 'MILLION') {
      amount += part * (word === 'THOUSAND' ? 1000 : 1000000)
      part = 0
    } else if (word !== 'AND') throw Error('Unclear written principal')
  }
  return amount + part
}
function principal(readings) {
  const amounts = []
  let words = 0
  for (const t of readings) {
    if (
      /\b(?:HOME EQUITY LINE|CREDIT LIMIT|LINE OF CREDIT|REVOLVING CREDIT|OPEN.END CREDIT|MODIFICATION AGREEMENT)\b/i.test(
        t,
      )
    )
      throw Error('Not an unambiguous closed-end security deed')
    for (const m of t.matchAll(
      /\b(?:(?:ORIGINAL )?LOAN AMOUNT|ORIGINAL PRINCIPAL AMOUNT)\s*:?\s*\$\s*([0-9.,;:]+)/gi,
    ))
      amounts.push(digits(m[1]))
    for (const m of t.matchAll(/\b(?:Dollars\s*)?\(U\.S\.\s*\$\s*([0-9.,;:]+)/gi))
      amounts.push(digits(m[1]))
    for (const m of t.matchAll(/(?:owes|pay) Lender ["'*]*([A-Z -]+?) AND (NO|\d\d)\/100/gi)) {
      words++
      amounts.push(
        spelled(m[1].replace(/([A-Z])(THOUSAND|MILLION)\b/gi, '$1 $2')) * 100 +
          (upper(m[2]) === 'NO' ? 0 : +m[2]),
      )
    }
  }
  const value = unique(amounts, 'principal')
  if (!words || !(value > 0) || !readings.some((t) => /Dollars \(U\.S\.\s*\$\s*[0-9]/i.test(t)))
    throw Error('Missing note principal in words or figures')
  return value / 100
}
function situs(readings) {
  const hits = []
  for (const t of readings) {
    for (const m of t.matchAll(
      /\bthe address of\s+(.{1,130}?)\s*,?\s*\b(?:Georgia|GA)\b[, ]+(\d{5}(?:-\d{4})?)\b/gi,
    )) {
      const raw = m[1].replace(/\s*\[(?:Street|City)\]\s*/gi, ' ').replace(/[ ,]+$/, '')
      const parts =
        /^([1-9]\d*[A-Z]? [A-Z0-9 .'-]+?(?:,? (?:UNIT|APT|STE|SUITE|#)\s*[A-Z0-9-]+)?)[, ]+(BROOKS|FAYETTEVILLE|PEACHTREE CITY|TYRONE|WOOLSEY|SENOIA|JONESBORO|FAIRBURN|RIVERDALE|HAMPTON|NEWNAN|SHARPSBURG|GRIFFIN|PALMETTO|LOVEJOY)$/i.exec(
          text(raw),
        )
      if (!parts || !/^30\d{3}/.test(m[2])) throw Error('Invalid collateral address')
      const unit = /[, ]+(?:UNIT|APT|STE|SUITE|#)\s*([A-Z0-9-]+)$/i.exec(parts[1])
      if (unit && /^(?:NULL|UNKNOWN|NONE|TBD|0+)$/.test(upper(unit[1]))) throw invalidSourceRecord;
      const site = address(unit ? parts[1].slice(0, unit.index) : parts[1])
      if (!site.street_suffix_type) throw invalidSourceRecord;
      site.unit_identifier = unit ? upper(unit[1]) : null
      site.city_name = upper(parts[2])
      const [zip, plus] = m[2].split('-')
      site.postal_code = zip
      site.plus_four_postal_code = plus || null
      hits.push({
        site,
        literal: text(m[0].replace(/^the address of\s+/i, '').replace(/\[(?:Street|City)\]/gi, '')),
      })
    }
  }
  unique(
    hits.map((x) => JSON.stringify(x.site)),
    'collateral address',
  )
  return hits[0]
}
function parties(readings) {
  const names = readings.flatMap((t) =>
    [
      ...t.matchAll(/\([AB]\) ["'*]?Borrower["'*]?\s*is (.{3,270}?)\.? Borrower is the grantor/gi),
    ].map((m) => {
      const value = upper(m[1]).split(
        /,? (?:AS JOINT TENANTS|AS TENANTS IN COMMON|CURRENTLY RESIDING AT|HUSBAND AND WIFE|A MARRIED |A SINGLE |AN UNMARRIED |A MARRIED COUPLE|AN INDIVIDUAL)\b/,
      )[0]
      return value.replace(/[.,]+$/, '').replace(/\./g, '')
    }),
  )
  const borrowers = unique(names, 'individual borrowers').split(/ AND | & /)
  return borrowers.map((name) => {
    const parts = name.split(' ')
    if (
      parts.length < 2 ||
      parts.length > 3 ||
      !parts.every((n) => /^[A-Z'-]+$/.test(n)) ||
      /\b(?:AS|LLC|INC|AND|OR|TRUST|ET AL|JR|SR|CORP|COMPANY|TRUSTEE|MARRIED|WIFE|HUSBAND|SINGLE|BANK|PARTNERSHIP|LP|II|III)\b/.test(
        name,
      )
    )
      throw Error('Ambiguous borrower')
    return person(parts[0], parts.at(-1), parts.length === 3 ? parts[1] : null)
  })
}
function parcelId(pages) {
  const ids = []
  for (const p of pages) {
    for (const t of Object.values(p)) {
      for (const m of t.matchAll(
        /\b(?:APN|PIN|TAX ID|MAP PARCEL|MAP AND PARCEL IDENTIFICATION|PARCEL ID(?: NUMBER)?)[\t :#]*([0-9]{4}[ -]?[A-Z0-9]{0,2}[ -]?\d{3})\b/gi,
      )) {
        const id = m[1].replace(/[ -]/g, '')
        if (id.length < 7 || id.length > 9) throw invalidSourceRecord;
        ids.push(id)
      }
    }
  }
  return ids.length ? unique(ids, 'parcel') : null
}
function minNumber(readings) {
  const numbers = new Set()
  for (const t of readings) {
    for (const m of t.matchAll(/\bMIN[: ]+([0-9-]{18,20})\b/gi)) {
      const min = m[1].replace(/-/g, '')
      const check = [...min].reverse().reduce((sum, n, i) => {
        const v = Number(n) * (i % 2 ? 2 : 1)
        return sum + (v > 9 ? v - 9 : v)
      }, 0)
      if (min.length === 18 && check % 10 === 0) numbers.add(min)
    }
  }
  if (numbers.size > 1) throw Error('Conflicting MINs')
  return [...numbers][0] || null
}
// The clerk embeds 300 dpi 1-bit scans. OCR loses X marks and often
// returns identical text for a marked and an empty box. Read only image 2.
function secondPage(bytes) {
  function locate(value) {
    const first = value.charCodeAt(0)
    for (let i = bytes.indexOf(first); i >= 0; i = bytes.indexOf(first, i + 1)) {
      let j = 1
      while (j < value.length && bytes[i + j] === value.charCodeAt(j)) j++
      if (j === value.length) return i
    }
    return -1
  }
  const prefix = '/Subtype/Image/Name/Im2/Width 2550/Height 3300/BitsPerComponent 1/Length '
  const start = locate(prefix)
  if (start < 0) return
  const head = bytes.subarray(start + prefix.length, start + prefix.length + 120).toString()
  const h =
    /^(\d+)\/ColorSpace\[\/Indexed\/DeviceRGB 1 (\d+) 0 R\]\/Filter\[\/LZWDecode\]>>stream\n/.exec(
      head,
    )
  if (!h || +h[1] > 1500000) return
  const palette = '\n' + h[2] + ' 0 obj\n<</Length 6>>stream\n'
  const at = locate(palette)
  if (
    at < 0 ||
    bytes.subarray(at + palette.length, at + palette.length + 6).toString('hex') !== 'ffffff000000'
  )
    return
  let offset = start + prefix.length + h[0].length
  const limit = offset + Number(h[1])
  const out = new Uint8Array(319 * 3300)
  const pos = new Uint32Array(4096),
    size = new Uint32Array(4096)
  // PDF LZW, EarlyChange=1. Dictionary entries are slices of the output.
  let width = 9,
    next = 258,
    prev = -1,
    written = 0,
    bits = 0,
    acc = 0
  while (offset < limit) {
    while (bits < width) {
      acc = acc * 256 + bytes[offset++]
      bits += 8
    }
    bits -= width
    const code = acc >> bits
    acc &= (1 << bits) - 1
    if (code === 257) return written === out.length ? out : null
    if (code === 256) {
      prev = -1
      next = 258
      width = 9
      continue
    }
    if (code > next || (code === next && prev < 0)) return
    const from = written
    if (code < 256) out[written++] = code
    else {
      const begin = code === next ? prev : pos[code]
      const len = code === next ? from - prev + 1 : size[code]
      if (written + len > out.length) return
      for (let i = 0; i < len; i++) out[written++] = out[begin + i]
    }
    if (prev >= 0 && next < 4096) {
      pos[next] = prev
      size[next++] = from - prev + 1
      if (next === (1 << width) - 1 && width < 12) width++
    }
    prev = from
  }
}
function marks(img, standard) {
  if (!img) return []
  const get = (x, y) => img[y * 319 + (x >> 3)] & (128 >> (x & 7))
  const boxes = []
  // Find isolated rectangular frames and measure the central ink independently.
  const original = img.slice()
  const steps = standard ? [-1, 1, -2550, 2550, -2551, -2549, 2551, 2549] : [-1, 1, -2550, 2550]
  const stack = []
  for (let j = 690; j < 2360; j++)
    for (let i = 120; i < 2000; i++) {
      if (!get(i, j)) continue
      let l = i,
        r = i,
        t = j,
        b = j
      stack.push(j * 2550 + i)
      while (stack.length) {
        const k = stack.pop(),
          x = k % 2550,
          y = (k - x) / 2550
        if (!get(x, y)) continue
        img[y * 319 + (x >> 3)] &= ~(128 >> (x & 7))
        if (x < l) l = x
        if (x > r) r = x
        if (y < t) t = y
        if (y > b) b = y
        if (stack.length > 10000) return []
        for (const d of steps) stack.push(k + d)
      }
      const w = r - l + 1,
        h = b - t + 1
      if (w >= 28 && h >= 28 && w <= 53 && h <= 53 && w / h >= 0.77 && w / h <= 1.58) {
        let ink = 0
        for (let y = t + 6; y <= b - 6; y++)
          for (let x = l + 6; x <= r - 6; x++)
            if (original[y * 319 + (x >> 3)] & (128 >> (x & 7))) ink++
        boxes.push([l, t, w, h, ink])
      }
    }
  return boxes
}
// On the uniform form the first column starts with Adjustable Rate,
// the second has Condo above PUD. Only the seven-box version has VA.
function riders(bytes, p) {
  if (!p) return {}
  const words = text(Object.values(p).join(' '))
  if (
    !/check box as applicable/i.test(words) ||
    !['Adjustable Rate', 'Condominium', 'Planned Unit Development', 'Second Home'].every((x) =>
      words.includes(x + ' Rider'),
    )
  )
    return {}
  const standard = /V\.A\. Rider/i.test(words)
  const boxes = marks(secondPage(bytes), standard)
  const grids = []
  for (const [left, top, width, height] of boxes) {
    const row = boxes
      .filter(
        ([x, y, w, h]) =>
          Math.abs(top - y) <= 7 &&
          x >= left &&
          Math.abs(width - w) <= 3 &&
          Math.abs(height - h) <= 3,
      )
      .sort(([x], [y]) => x - y)
    if (row.length !== 3 || row[1][0] - left < 350 || row[2][0] - row[1][0] < 420) continue
    const columns = row.map(([x, y]) =>
      boxes.filter(
        ([l, t, w, h]) =>
          Math.abs(l - x) <= 4 &&
          t >= y &&
          t - y <= height * 3 &&
          Math.abs(w - width) <= 3 &&
          Math.abs(h - height) <= 3,
      ),
    )
    if (columns.map((c) => c.length).join() !== (standard ? '3,2,2' : '3,2,1')) continue
    if (
      columns.some((col) =>
        col.some((v, i) => i && Math.abs(v[1] - col[i - 1][1] - height - 3) > 5),
      )
    )
      continue
    grids.push(columns)
  }
  if (grids.length !== 1) return {}
  const [a, b, c] = grids[0]
  const checked = ([, , w, h, ink]) => {
    const fill = ink / ((w - 12) * (h - 12))
    if (fill < 0.02) return false
    return fill >= 0.19 && fill < 0.7 ? true : null
  }
  return {
    adjustable: checked(a[0]),
    condo: checked(b[0]),
    pud: checked(b[1]),
    va: standard && checked(c[1]),
    second: checked(standard ? c[0] : a[2]),
  }
}

async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  if (docs.length !== 1) throw Error('Expected one recorded security deed')
  const { name, request } = docs[0]
  const ref = /^sd-(\d+)-(\d+)-(\d+)-(\d{8})$/.exec(name)
  if (
    !ref ||
    +ref[3] < 1 ||
    request.method !== 'GET' ||
    Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
    Object.keys(request.multiValueQueryString ?? {}).join() !== 'g' ||
    request.multiValueQueryString.g.length !== 1 ||
    !/^0\.\d+$/.test(request.multiValueQueryString.g[0]) ||
    request.url !==
      'http://fccottweb.fayettecountyga.gov/external/HTML5Viewer/wscottfilexfer.asmx/RetrieveCachedPDF'
  )
    throw Error('Missing public instrument')
  const [, book, page, count, day] = ref
  const bytes = readCaptureBytes(name)
  const pages = ocr(bytes, { engines: true, pages: Math.min(4, +count) })
  if (
    pages.length !== Math.min(4, +count) ||
    pages.some((p) => !text(p.vision || p.tesseract || p.livetext))
  )
    throw Error('Missing in-scope page')
  for (const [i, p] of pages.entries()) {
    const numbers = Object.values(p).flatMap((v) =>
      [...v.matchAll(/\bPage (\d+) of (\d+)\b/gi)].map((m) => [+m[1], +m[2]]),
    )
    if (!numbers.some(([n, total]) => n === i + 1 && total === +count))
      throw Error('Missing or conflicting recorded page')
  }
  const readings = [text(pages.map((p) => p.vision || p.tesseract || p.livetext).join(' '))]
  if (pages.every((p) => p.livetext)) readings.push(text(pages.map((p) => p.livetext).join(' ')))
  const fronts = Object.values(pages[0]).map(text)
  const stamps = fronts.flatMap((t) => [
    ...t.matchAll(/\bBK\s*(\d+)\s*P[GA]\s*(\d+)\s*-\s*(\d+)/gi),
  ])
  if (
    !stamps.length ||
    stamps.some(
      (m) => m[1] !== book || m[2] !== page || +m[3] - Number(page) + 1 !== Number(count),
    ) ||
    !fronts.some((t) => /Fayette(?: County)?,? GA\.? Clerk Superior Court/i.test(t))
  )
    throw invalidSourceRecord;
  const recording_date = unique(
    fronts.flatMap((t) =>
      [...t.matchAll(/\bRecorded:\s*(?:\$[0-9.,]+ )?(\d{1,2}\/\d{1,2}\/\d{4})\b/gi)].map((m) =>
        date(m[1]),
      ),
    ),
    'recording date',
  )
  const t = readings[0]
  if (
    recording_date.replace(/-/g, '') !== day ||
    !(/\bSECURITY DEED\b/i.test(t) && /\bpromissory note\b/i.test(t)) ||
    /\b(?:TRACT|PARCEL) (?:TWO|2)\b/i.test(t)
  )
    throw invalidSourceRecord;
  const dates = (re) => readings.flatMap((t) => [...t.matchAll(re)].map((m) => date(m[1])))
  const note_date = unique(
    dates(/promissory note (?:signed by Borrower and )?dated\.? ([a-z]+ \d{1,2}[.,] ?\d{4})/gi),
    'note date',
  )
  const end_date = unique(
    dates(
      /(?:in full not later than|MATURITY DATE(?: FOR SUCH DEBT)?:) ([a-z]+ \d{1,2}[.,] ?\d{4})/gi,
    ),
    'maturity',
  )
  if (note_date > recording_date || end_date <= note_date) throw Error('Invalid dates')
  const amount = principal(readings)
  const rider = riders(bytes, pages[1])
  const { site, literal } = situs(readings)
  const parcel = parcelId(pages)
  const lenderReadings = readings.flatMap((t) =>
    [...t.matchAll(/\bLender["'”]{1,2}\s*is (.{2,120}?)\.? Lender\s*is\s*a/gi)].map((m) =>
      upper(m[1]),
    ),
  )
  const lender_name = unique(
    lenderReadings.map((value) => {
      const candidate = value.replace(/\bDUA\b/, 'DBA')
      return lenderReadings.includes(candidate) ? candidate : value
    }),
    'lender',
  )
  const borrowers = parties(readings)
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await emit('normalized_address', site)
  if (parcel) await emit('parcel', { parcel_identifier: parcel })
  await emit('deed', { book, page, deed_type: 'Security Deed' })

  await emit('loan', {
    loan_identifier: '13113:' + book + '/' + page,
    loan_amount: amount,
    note_amount: amount,
    note_date,
    recording_date,
    end_date,
    lender_name,
    borrower_count: borrowers.length,
    property_address_as_written: literal,
    mers_mortgage_identification_number: minNumber(readings),
    planned_unit_development_rider_indicator: rider.pud ?? null,
    condominium_rider_indicator: rider.condo ?? null,
    loan_closing_date: null,
    interest_rate_type: rider.adjustable ? 'Adjustable' : null,
    lien_priority_type: null,
    loan_purpose_type: /PURCHASE MONEY SECURITY DEED/i.test(t) ? 'Purchase' : null,
    loan_term_months: null,
    mortgage_type: rider.va ? 'Va' : null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    trustee_name: null,
    occupancy: rider.second ? 'SecondHome' : null,
  })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) await link('parcel_has_loan', 'parcel', 'loan')
  for (const [i, person] of borrowers.entries()) {
    const k = 'person_' + i
    await writeJson(k, person)
    await link('person_has_source_http_request', k, 'source_http_request')
    await link('person_has_loan', k, 'loan')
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
