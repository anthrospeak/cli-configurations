function apnOf(input) {
  const id = input.parcel_id ?? input.request_identifier
  if (
    Object.keys(input).length !== 1 ||
    typeof id !== 'string' ||
    !/^(?:\d{10}|\d{3}-\d{3}-\d{2}-\d{2})$/.test(id) ||
    /^0[-0]+$/.test(id)
  )
    throw Error('Expected only a ten-digit San Diego APN')
  return id.replace(/-/g, '')
}

// Search the Treasurer's recent public reports in index order. These
// are tax auctions only. No assumption about undocumented private sales.
const indexUrl =
  'https://www.sdttc.com/content/ttc/en/tax-collection/property-tax-sales/prior-sales-results.html'
const reportPattern =
  /^https:\/\/www\.sdttc\.com\/content\/dam\/ttc\/docs\/(?:taxcollection\/)?final[-_]?report[-_]?of[-_]?sale[-_a-z0-9]+\.pdf$/i
export async function fetch({ input, tools }) {
  const apn = apnOf(input)
  const index = await tools.http.get(indexUrl)
  if (index.status !== 200) throw Error('Prior sales index HTTP ' + index.status)
  const urls = new Set()
  for (const m of index.text().matchAll(/\bhref=["']([^"']+\.pdf)["']/gi)) {
    const url = m[1].startsWith('/') ? 'https://www.sdttc.com' + m[1] : m[1]
    if (reportPattern.test(url)) urls.add(url)
  }
  if (!urls.size) throw Error('No final reports indexed')
  let unsupported = 0
  for (const url of [...urls].slice(0, 5)) {
    const response = await tools.http.get(url)
    if (response.status !== 200) throw Error('Sale report HTTP ' + response.status)
    let sales
    try {
      sales = Array.from(soldRows(response.body))
    } catch {
      unsupported++
      continue
    }
    const matches = sales.filter((s) => s.apn === apn)
    if (matches.length > 1) throw Error('Ambiguous sale')
    if (matches.length === 1) {
      await tools.capture.save('sales', response)
      await captureParcel(tools, apn)
      return
    }
  }
  throw Error('No supported sale in recent reports, unsupported layouts: ' + unsupported)
}

async function captureParcel(tools, apn) {
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn='${apn}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes.apn !== apn
  ) {
    throw Error('Expected one matching SANDAG parcel')
  }
  await tools.capture.save('parcel', reply)
}
// These county reports have text layers. Read their exact digits, including
// cents and APN zeros. QuickJS has no zlib. Decode only the bounded Flate
// streams used by these reports, failing closed on other PDF layouts.
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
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

function* reportPages(bytes) {
  const pdf = binaryString(bytes)
  const pageIds = new Set(Array.from(pdf.matchAll(/\/Contents\s+(\d+) 0 R/g), (m) => m[1]))
  const streams =
    /(\d+) 0 obj\s*<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g
  for (const match of pdf.matchAll(streams)) {
    if (!pageIds.delete(match[1])) continue
    const start = match.index + match[0].length
    yield inflate(bytes.slice(start, start + Number(match[2])))
  }
  if (pageIds.size) throw Error('Unsupported county sale report page')
}
// The Treasurer prints item, APN, minimum bid, default data, sale
// price and deed details in that order. Ignore the default recording date.
function* soldRows(bytes) {
  if (binaryString(bytes.slice(0, 5)) !== '%PDF-') throw Error('Expected PDF')
  let tables = 0
  for (const page of reportPages(bytes)) {
    const cells = []
    for (const block of page.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const value = Array.from(block[1].matchAll(/\(((?:\\.|[^()\\])*)\)/g), (m) => m[1])
        .join('')
        .trim()
      if (value) cells.push(value)
    }
    const text = cells.join(' ').replace(/\s*-\s*/g, '-')
    if (
      !text.includes('ITEM NUMBER TRA/APN') ||
      !text.includes('SALE PRICE') ||
      !text.includes('DATE OF DEED')
    )
      continue
    tables++
    const rows = text.split(/(?=\b\d{4} \d{5}\/\d{3}-\d{3}-\d{2}-\d{2}\b)/)
    const soldCount = (text.match(/\bSOLD-\w+ ONLINE AUCTION\b/g) || []).length
    let parsed = 0
    for (const line of rows) {
      const parcel = /^\d{4} \d{5}\/(\d{3}-\d{3}-\d{2}-\d{2})\b/.exec(line)
      if (!parcel) continue
      const sale =
        /\d{4}-\d{7} \d{1,2}\/\d{1,2}\/\d{4} \$([\d,]+\.\d{2}) (?:\$[\d,.]+ )+SOLD-\w+ ONLINE AUCTION\b.{1,200}? (\d{1,2})\/(\d{1,2})\/(\d{4}) \d{4}-\d{7}\b/.exec(
          line,
        )
      if (!sale) continue
      const date = [sale[4], sale[2].padStart(2, '0'), sale[3].padStart(2, '0')].join('-')
      const price = Number(sale[1].replace(/,/g, ''))
      if (
        Date.parse(date) <= Date.now() &&
        price > 0 &&
        Number.isFinite(price) &&
        new Date(date).toISOString().slice(0, 10) === date
      ) {
        parsed++
        yield { apn: parcel[1].replace(/-/g, ''), date, price }
      }
    }
    if (parsed !== soldCount) throw Error('Unrecognized sold row in report')
  }
  if (!tables) throw Error('No recognizable sale tables in report')
}
