import { createHash } from 'node:crypto'

const base = 'https://search.leonpa.gov/'
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0+$)\d{6}[ A-Z0-9]{6}[A-Z0-9]$/.test(input.parcel_id)
  )
    throw Error('Expected only a Leon parcel_id')
  // Only the approved public Search Agreement. The form and its transient state stay in memory.
  const form = await tools.http.request({
    url: base + 'Terms',
    method: 'GET',
    multiValueQueryString: { requestedAction: ['Property'] },
  })
  if (form.status !== 200) throw Error('Search Agreement unavailable')
  const html = form.text()
  const notice = html
    .split('Data Disclaimer:')[1]
    ?.split('By clicking')[0]
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const $ = tools.cheerio.load(html)
  const token = $('form[action="/Terms/Agree"] input[name="__RequestVerificationToken"]').attr('value')
  if (
    !token ||
    !notice ||
    createHash('sha256').update(notice).digest('hex') !==
      '90cba914deb962641507f02edbac6c51dc64e8dac51f79f3715fae9d4e6e606f' ||
    $('input[name="redirectTarget"]').attr('value') !== 'Property'
  )
    throw Error('Review changed Leon Search Agreement')
  const acceptance = await tools.http.request({
    url: base + 'Terms/Agree',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'redirectTarget=Property&__RequestVerificationToken=' + encodeURIComponent(token),
  })
  if (acceptance.status !== 302 || acceptance.headers.location !== '/Search/Property')
    throw Error('Search Agreement not acknowledged: ' + acceptance.status)
  const report = await tools.http.request({
    url: base + 'Property/DetailsPdf/' + encodeURIComponent(input.parcel_id),
    method: 'GET',
  })
  if (report.status !== 200 || report.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('No parcel printout: ' + report.status)
  if (reportFields(report.body).id !== input.parcel_id) throw Error('Parcel printout mismatch')
  await tools.capture.save('report', report)
}

function street(s) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AV|AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING|WALK|PASS|SQ|GLN|LNDG|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      s,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6]))
  )
    throw Error('Missing or ambiguous street')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] === 'AV' ? 'Ave' : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'FL',
    county_name: 'Leon',
    country_code: 'US',
    route_number: null,
  }
}
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 262144 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// LCPA's parcel printout uses a fixed letter-size background with a separate
// deflated foreground for populated fields. Reject changed or repeated summaries.
function reportFields(bytes) {
  if (bytes.length > 16000000) throw Error('Oversized parcel printout')
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf)) throw Error('Incomplete parcel printout')
  const summaries = []
  for (const m of pdf.matchAll(
    /\d+ 0 obj\s*<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/g,
  )) {
    const start = m.index + m[0].length,
      size = Number(m[1])
    if (size < 100 || size > 65536) continue
    if (!/^\r?\nendstream/.test(pdf.slice(start + size, start + size + 20)))
      throw Error('Invalid printout stream')
    const text = inflate(Uint8Array.from(bytes.subarray(start, start + size)))
    if (!text.includes("(Leon County)'")) continue
    const cells = []
    for (const item of text.matchAll(
      /1\.00 \.00 \.00 1\.00 ([\d.]+) -([\d.]+) +Tm\s*(?:[.\d-]+ [.\d-]+ Td\s*)?\(([^\r\n]*)\)'/g,
    )) {
      const value = item[3].replace(/\\([()\\])/g, '$1').trim()
      if (value) cells.push({ x: +item[1], y: +item[2], value })
    }
    summaries.push(cells)
  }
  if (summaries.length !== 1) throw Error('Missing or ambiguous Leon parcel summary')
  const cells = summaries[0]
  function column(x, lo, hi) {
    return cells
      .filter((c) => Math.abs(c.x - x) < 1.5 && c.y >= lo && c.y <= hi)
      .sort((a, b) => a.y - b.y)
  }
  function one(x, lo, hi) {
    const values = column(x, lo, hi)
    if (values.length !== 1) throw Error('Missing or ambiguous parcel field at ' + x + '/' + lo)
    return values[0].value
  }
  const id = one(39, 105, 128)
  if (!/^(?!0+$)\d{6}[ A-Z0-9]{6}[A-Z0-9]$/.test(id)) throw Error('Missing parcel number')
  const site = street(one(308, 105, 129).replace(/\s+/g, ' '))
  const use = one(308, 140, 174)
  if (!/^\d{4} - /.test(use) || (/^04/.test(use) && !site.unit_identifier))
    throw Error('Missing use code or condominium unit')
  return { id, site, use, column, one, cells }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
