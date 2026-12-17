// Sacramento Clerk/Recorder public index. Records are indexed by instrument, not APN.
const site = 'https://recordersdocumentindex.saccounty.gov/'
const api = site + 'SearchService/api/'
async function searchClient(tools) {
  // The public site's anonymous session is short-lived. Only save the search response.
  const init = await tools.http.request({
    url: api + 'SearchConfiguration?unique=' + Date.now(),
    headers: { Referer: site },
  })
  if (init.status !== 200) throw Error('Recorder configuration HTTP ' + init.status)
  const session = init.json()?.HandShakeSecurity
  if (!session?.EncryptedKey || !session.Password) throw Error('Recorder public session unavailable')

  return async (filters) => {
    const params = {
      DocumentClass: 'OfficialRecords', ProfileID: 'Public', IsBasicSearch: 'false',
      NameTypeID: '0', StartRow: '0', Rows: '200', ...filters,
    }
    const response = await tools.http.request({
      url: api + 'Search/GetSearchResults',
      multiValueQueryString: Object.fromEntries(Object.entries(params).map(([key, value]) => [key, [value]])),
      headers: { Referer: site, EncryptedKey: session.EncryptedKey, Password: session.Password },
    })
    if (response.status !== 200) throw Error('Recorder search HTTP ' + response.status)
    const result = response.json()
    const total = Number(result?.ResultCount ?? NaN)
    const records = result?.SearchResults ?? []
    if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(records) || (total && !records.length)) {
      throw Error('Invalid recorder search result')
    }
    return { response, total, records }
  }
}

// The recorder index omits collateral. Discover corroboratable trust deeds by
// publication day. The selector only identifies the issue and instrument.
async function newspaper(tools, issue) {
  const pdf = await tools.http.get('https://www.dailyrecorder.news/LegalNotices/SAC-' + issue + '.pdf')
  if (pdf.status === 404) return null
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing Daily Recorder issue ' + issue + ' HTTP ' + pdf.status)
  return pdf
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Only publication dates are supported')
  const rows = new Map()
  const gaps = ['Publication dates only. Requires a complete, unambiguous trustee sale on one page.']
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    const issue = new Date(day).toISOString().slice(0, 10)
    const pdf = await newspaper(tools, issue)
    if (!pdf) {
      gaps.push('No issue found for ' + issue)
      continue
    }
    for (const id of sales(pdf.body, issue).keys()) {
      if (!rows.has(id)) rows.set(id, { request_identifier: id, publication_date: issue })
    }
  }
  return { rows: [...rows.values()], listed_count: rows.size, gaps }
}

export async function fetch({ input, params, tools }) {
  const { request_identifier: id, publication_date: issue } = input
  if (Object.keys(input).length !== 2 || Object.keys(params ?? {}).length ||
      typeof id !== 'string' || !/^\d{12}$/.test(id) || !validDate(issue))
    throw Error('Expected an unmodified Daily Recorder listing')
  const pdf = await newspaper(tools, issue)
  const evidence = pdf && sales(pdf.body, issue).get(id)
  if (!evidence) throw Error('No unique trustee sale for this instrument')
  const search = await searchClient(tools)
  const { total, records, response } = await search({ DocNumberFrom: id, DocNumberTo: id })
  if (total !== 1 || records.length !== 1 || String(records[0].PrimaryDocNumber) !== id ||
      recordingDate(records[0].DocumentDate) !== evidence.recorded ||
      !records[0].FilingCode.split(/<br\s*\/?>/i).some(s => /^(?:CONSTRUCTION )?DEED OF TRUST$/i.test(s.trim())))
    throw Error('Expected one matching Sacramento trust deed')
  const parcel = await tools.http.get('https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + evidence.apn)
  if (parcel.status !== 200 || parcel.json()?.APN !== evidence.apn) throw Error('Assessor APN mismatch')
  await tools.capture.save('instrument', response)
  await tools.capture.save('parcel', parcel)
  await tools.capture.save('notice-' + evidence.page, pdf)
}

// The Daily Recorder uses linearized PDFs with literal text in Flate page streams.
// Keep pages separate. Never concatenate notices across columns of another page.
function* pages(bytes, issue) {
  if (bytes.length > 16000000) throw Error('Daily Recorder issue too large')
  const pdf = binaryString(bytes)
  const streams = new Map()
  for (const m of pdf.matchAll(/\b(\d+) 0 obj\s*<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length
    streams.set(m[1], bytes.subarray(start, start + Number(m[2])))
  }
  let count = 0
  for (const page of pdf.matchAll(/\b\d+ 0 obj\s*<<\s*\/Contents\s*(\[(?:\s*\d+ 0 R\s*)+\]|\d+ 0 R)/g)) {
    if (++count > 100) throw Error('Too many pages')
    let raw = ''
    for (const ref of page[1].matchAll(/(\d+) 0 R/g)) {
      const stream = streams.get(ref[1])
      if (!stream || raw.length > 1000000) throw Error('Unsupported newspaper PDF layout')
      raw += inflate(stream)
    }
    const text = [...raw.matchAll(/\(((?:[^()\\]|\\.)*)\)/g)].map(m => m[1]).join('')
      .replace(/\\222|’/g, "'").replace(/\\([()\\])/g, '$1')
      .toUpperCase().replace(/\s+/g, ' ').replace(/- /g, '-')
    const [year, month, day] = issue.split('-')
    const months = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ')
    const header = text.slice(0, 150)
    if (!header.includes('THE DAILY RECORDER') || !header.includes(months[Number(month) - 1] + ' ' + Number(day) + ', ' + year))
      throw Error('Daily Recorder issue date mismatch')
    yield { text, page: count }
  }
  if (!count || count !== Number(/\/Linearized\s+1\b[^>]*?\/N\s+(\d+)/.exec(pdf)?.[1]))
    throw Error('Incomplete Daily Recorder PDF')
}

// Bounded RFC 1951 decoder adapted from the San Diego sale report handler.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Unsupported report compression')
  let bit = 16
  function bits(count) {
    const i = bit >> 3
    const n = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> (bit & 7)
    bit += count
    if (bit > (bytes.length - 4) * 8) throw Error('Truncated report stream')
    return n & ((1 << count) - 1)
  }
  // Canonical Huffman codes, grouped by bit length (RFC 1951).
  function decoder(lengths) {
    const codes = []
    let next = 0
    for (let width = 1; width <= 15; width++) {
      next <<= 1
      codes[width] = []
      lengths.forEach((length, symbol) => {
        if (length === width) codes[width][next++] = symbol
      })
    }
    return () => {
      let code = 0
      for (let width = 1; width <= 15; width++) {
        code = code * 2 + bits(1)
        if (codes[width][code] !== undefined) return codes[width][code]
      }
      throw Error('Invalid compressed code')
    }
  }
  function tables(type) {
    if (type === 1)
      return [
        decoder(
          Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
        ),
        decoder(Array(32).fill(5)),
      ]
    if (type !== 2) throw Error('Unsupported compression block')
    const literals = bits(5) + 257,
      distances = bits(5) + 1,
      count = bits(4) + 4
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
    const sizes = Array(19).fill(0)
    for (let i = 0; i < count; i++) sizes[order[i]] = bits(3)
    const read = decoder(sizes)
    const lengths = []
    while (lengths.length < literals + distances) {
      const symbol = read()
      if (symbol < 16) lengths.push(symbol)
      else {
        const repeat = symbol === 16 ? bits(2) + 3 : symbol === 17 ? bits(3) + 3 : bits(7) + 11
        const value = symbol === 16 ? lengths[lengths.length - 1] : 0
        for (let n = 0; n < repeat; n++) lengths.push(value)
      }
    }
    return [decoder(lengths.slice(0, literals)), decoder(lengths.slice(literals))]
  }

  const bases = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ]
  const output = []
  let last
  do {
    last = bits(1)
    const [literal, distance] = tables(bits(2))
    for (;;) {
      if (output.length > 1048576) throw Error('Report page too large')
      const code = literal()
      if (code === 256) break
      if (code < 256) {
        output.push(code)
        continue
      }
      if (code > 285) throw Error('Invalid match length')
      const index = code - 257
      const length = bases[index] + bits(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const offset = d < 4 ? d + 1 : ((2 + (d & 1)) << extra) + 1 + bits(extra)
      if (offset > output.length || d >= 30) throw Error('Invalid match offset')
      for (let j = 0; j < length; j++) output.push(output[output.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of output) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  const checksum = bytes.slice(-4).reduce((n, v) => n * 256 + v, 0)
  if (checksum !== b * 65536 + a) throw Error('Bad report checksum')
  return binaryString(output)
}

function binaryString(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.slice(i, i + 4096))
  return text
}

function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
}

function recordingDate(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) return null
  const date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  return validDate(date) ? date : null
}

// Require a complete, single trustee sale between newspaper publication IDs.
// Never take an APN from the tail of another notice or the sale venue as situs.
function parseSale(block) {
  const headings = [...block.matchAll(/\bNOTICE OF TRUSTEE(?:'S|S)? SALE\b/g)]
  if (headings.length !== 1 || headings[0].index > 350 ||
      !/^(?:TRUSTEE SALES )?(?:T\.?S\.?\s*NO\b|NOTICE OF TRUSTEE)/.test(block)) return
  const filing = /\bRECORDED (?:ON )?(\d{1,2}\/\d{1,2}\/\d{4}),? AS INSTRUMENT (?:NO\.?|NUMBER|#)\s*(\d{12})\b/.exec(block)
  if (!filing || filing.index < headings[0].index || filing.index > 3000 ||
      !/\bDEED OF TRUST\b/.test(block.slice(headings[0].index, filing.index)) ||
      !/SACRAMENTO COUNTY/.test(block.slice(filing.index, filing.index + 240)) ||
      block.match(/\b\d{12}\b/g)?.length !== 1) return
  const recorded = recordingDate(filing[1])
  const id = filing[2]
  if (!recorded || id.slice(0, 8) !== recorded.replace(/-/g, '')) return
  const labels = [...block.matchAll(/\bA\.?P\.?N\.?\s*:?\s*(\d{3}-\d{4}-\d{3}-\d{4})\b/g)]
  const apns = new Set(block.match(/\b\d{3}-\d{4}-\d{3}(?:-\d{4})?\b/g))
  if (!labels.length || labels[0].index > 400 || apns.size !== 1 ||
      labels.length !== block.match(/\bA\.?P\.?N\b/g)?.length) return
  const addresses = [...block.matchAll(/\bSTREET ADDRESS (?:OR|AND) OTHER COMMON DESIGNATION[^:;]{0,130}:\s*([^:;]{1,140}?\bCA(?:LIFORNIA)?\s+\d{5}(?:-\d{4})?)\b/g)]
  if (addresses.length !== 1 || addresses[0].index <= filing.index) return
  const end = addresses[0].index + addresses[0][0].length
  const body = block.slice(0, end)
  if (!/^\s*[.,]?\s*(?:A\.?P\.?N\b|LEGAL DESCRIPTION|THE UNDERSIGNED|$)/.test(block.slice(end)) ||
      body.match(/\bT\.?S\.?\s*NO\b/g)?.length !== 1 ||
      body.match(/\bYOU ARE IN DEFAULT\b/g)?.length !== 1 ||
      /\b(?:PPP\s*#|SC\s*-?\s*\d{6,8}|NOTICE OF (?!TRUSTEE|SALE))/.test(body)) return
  const header = block.slice(0, filing.index)
  const property = /\bPROPERTY ADDRESS:\s*([^:;]{1,140}?\bCA(?:LIFORNIA)?\s+\d{5}(?:-\d{4})?)\b/.exec(header)
  const normalize = line => line.replace(/[.,]/g, '').replace(/\s+/g, ' ')
  if (header.includes('PROPERTY ADDRESS:') && (!property || normalize(property[1]) !== normalize(addresses[0][1]))) return
  const prefix = header.trim()
  const trustee = prefix.match(/\bDULY APPOINTED TRUSTEE:\s*([A-Z0-9][A-Z0-9 &.,'-]{1,100}?)(?: DEED OF TRUST)?$/)?.[1] ??
    prefix.match(/\b[AP]\.?M\.?, ([A-Z][A-Z0-9 &,'-]{1,90} (?:LLC|INC\.?|CORP\.?|CORPORATION)),? AS (?:THE )?DULY APPOINTED TRUSTEE,? UNDER AND PURSUANT TO DEED OF TRUST$/)?.[1] ?? null
  return { id, recorded, apn: labels[0][1].replace(/-/g, ''), street: addresses[0][1], trustee }
}

function sales(bytes, issue) {
  const results = new Map()
  const counts = new Map()
  for (const { text, page } of pages(bytes, issue)) {
    for (const id of text.match(/\b\d{12}\b/g) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1)
    const blocks = text.split(/\bSC\s*-\s*\d{6,8}\s*#/)
    for (const block of blocks.slice(1, -1)) {
      const sale = parseSale(block.trim())
      if (sale && sale.recorded <= issue) results.set(sale.id, { ...sale, page })
    }
  }
  for (const id of results.keys()) if (counts.get(id) !== 1) results.delete(id)
  return results
}
