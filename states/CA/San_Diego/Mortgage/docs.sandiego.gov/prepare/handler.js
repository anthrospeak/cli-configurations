export async function fetch({ input, tools }) {
  const url = input.url ?? input.request_identifier
  if (Object.keys(input).length !== 1 || typeof url !== 'string' || !exhibitUrl.test(url))
    throw Error('Expected only a public City Council exhibit URL')
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Council exhibit HTTP ' + response.status)
  const { apn: parcel_id, id } = exhibitFacts(response.body)
  await tools.capture.save('exhibit-' + id, response)
  // An eight-digit APN must identify a unique parcel, including any suffix.
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn_8='${parcel_id.slice(0, 8)}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0].attributes.apn.startsWith(parcel_id)
  )
    throw Error('Unresolved or ambiguous parcel')
  await tools.capture.save('parcel', reply)
}
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Unsupported PDF compression')
  let bit = 16
  function bits(count) {
    const i = bit >> 3
    const n = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> (bit & 7)
    bit += count
    if (bit > (bytes.length - 4) * 8) throw Error('Truncated PDF stream')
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
  if (checksum !== b * 65536 + a) throw Error('Bad PDF checksum')
  return binaryString(output)
}

function binaryString(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.slice(i, i + 4096))
  return text
}

// Council attachments with a first-page text layer, single-byte fonts and
// explicit ToUnicode maps. No guess at the glyphs of other PDF encodings.
function firstPage(bytes) {
  const pdf = binaryString(bytes)
  if (!pdf.startsWith('%PDF-') || bytes.length > 8 * 1024 * 1024)
    throw Error('Expected a bounded PDF')
  const objects = new Map()
  for (const m of pdf.matchAll(/(?:^|\n)(\d+) 0 obj\s+([\s\S]*?)\s+endobj/g)) {
    if (objects.has(m[1])) throw Error('Revised PDF object')
    objects.set(m[1], m[2])
  }
  function stream(id) {
    const s = objects.get(id)
    const header = /^<<\s*\/Filter\s*\/FlateDecode\s*\/Length (\d+) 0 R\s*>>\s*stream\r?\n/.exec(s)
    if (!header) throw Error('Unsupported exhibit text stream')
    const size = Number(objects.get(header[1]))
    if (!(size > 0 && size < 2000000) || !/^\s*endstream$/.test(s.slice(header[0].length + size)))
      throw Error('Bad exhibit stream length')
    return inflate(
      Array.from(s.slice(header[0].length, header[0].length + size), (v) => v.charCodeAt(0)),
    )
  }
  const trees = [...objects.values()].filter((s) => /\/Type\s*\/Pages\b/.test(s))
  if (trees.length !== 1) throw Error('Unsupported page tree')
  const page = objects.get(/\/Kids\s*\[\s*(\d+) 0 R/.exec(trees[0])?.[1])
  const resources = objects.get(/\/Resources (\d+) 0 R/.exec(page)?.[1])
  const fonts = new Map()
  for (const font of resources.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    const map = new Map()
    const chars = stream(/\/ToUnicode (\d+) 0 R/.exec(objects.get(font[2]))?.[1])
    for (const pair of chars.matchAll(/<([\da-f]{2})>\s*<([\da-f]{4})>/gi))
      map.set(parseInt(pair[1], 16), String.fromCharCode(parseInt(pair[2], 16)))
    fonts.set(font[1], map)
  }
  const body = stream(/\/Contents (\d+) 0 R/.exec(page)?.[1])
  let font,
    lines = []
  for (const block of body.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    let text = ''
    for (const token of block[1].matchAll(/\/(F\d+) [\d.]+ Tf|\(((?:\\.|[^()\\])*)\)/g)) {
      if (token[1]) {
        font = fonts.get(token[1])
        continue
      }
      const word = token[2].replace(/\\([0-7]{1,3}|.)/g, (_, v) =>
        /^[0-7]/.test(v)
          ? String.fromCharCode(parseInt(v, 8))
          : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[v] ?? v),
      )
      for (const c of word) {
        const glyph = font?.get(c.charCodeAt(0))
        if (glyph == null) throw Error('Missing glyph')
        text += glyph
      }
    }
    if (text) lines.push(text)
  }
  return lines.join(' ').replace(/\s+/g, ' ')
}

function isoDate(text) {
  const [month, day, year] = text.replace(',', '').split(' ')
  if (
    !/^(January|February|March|April|May|June|July|August|September|October|November|December)$/i.test(
      month,
    )
  )
    throw Error('Invalid month')
  const m = 'jan feb mar apr may jun jul aug sep oct nov dec'
    .split(' ')
    .indexOf(month.slice(0, 3).toLowerCase())
  const date = new Date(Date.UTC(Number(year), m, Number(day)))
  if (m < 0 || date.getUTCMonth() !== m) throw Error('Invalid document date')
  return date.toISOString().slice(0, 10)
}

const exhibitUrl = /^https:\/\/docs\.sandiego\.gov\/councildockets_attach\/[\w/-]+\.pdf$/
function exhibitFacts(bytes) {
  const page = firstPage(bytes).replace(/(\d)\s*-\s*(?=\d)/g, '$1-')
  const ids = page.match(/\b\d{3}-\d{3}-\d{2}(?:-\d{2})?\b/g)
  const printed = /\bAPN:?\s*(\d{3}-\d{3}-\d{2}(?:-\d{2})?)\b/i.exec(page)?.[1]
  if (
    !printed ||
    new Set(ids).size !== 1 ||
    ids[0] !== printed ||
    !/subordination agreement/i.test(page)
  )
    throw Error('No unambiguous exhibit APN')
  const recitals = Array.from(
    page.matchAll(
      /original principal amount of \$([\d,]+(?:\.\d{2})?)\b.{0,100}?promissory note.{0,80}?dated (?:as of )?([a-z]+ \d{1,2}, \d{4}).{0,70}?secured by a(?:\s*n)? [^.;]{0,50}?deed of trust.{0,240}?recorded in the official records of San Diego County on ([a-z]+ \d{1,2}, \d{4}) as Instrument No\.?\s*(\d{4}-\d{7})\b/gi,
    ),
  )
  if (recitals.length !== 1) throw Error('Expected one recorded principal, note and deed recital')
  const [text, principal, note, record, id] = recitals[0]
  const amount = Number(principal.replace(/,/g, ''))
  const recorded = isoDate(record),
    signed = isoDate(note)
  if (
    !/^\d{1,3}(?:,\d{3})*(?:\.\d{2})?$|^\d+(?:\.\d{2})?$/.test(principal) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    record.slice(-4) !== id.slice(0, 4) ||
    signed > recorded ||
    Date.parse(recorded) > Date.now()
  )
    throw Error('Invalid principal or dates')
  const agency =
    /promissory note in favor of the Agency/i.test(text) &&
    /Redevelopment Agency of the City of San Diego.{0,95}“\s*Agency\s*”/i.test(page)
  return { apn: printed.replace(/-/g, ''), id, recorded, signed, amount, agency }
}
