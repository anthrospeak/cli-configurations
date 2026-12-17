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

function address(row) {
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const dir = (v) => {
    if (!clean(v)) return null
    if (!/^(N|NE|E|SE|S|SW|W|NW)$/.test(clean(v))) throw Error('Unsupported situs direction')
    return clean(v)
  }
  const suffix = clean(row.situs_suffix)
  const placeholder =
    /^(?:UNKNOWN|NONE|NULL|N\/?A|VACANT|NO (?:SITUS|ADDRESS)|UNASSIGNED|UNNAMED|TBD|0+)$/i
  if (
    !Number.isInteger(row.situs_address) ||
    row.situs_address <= 0 ||
    !street ||
    !/[A-Z]/i.test(street) ||
    placeholder.test(street) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !zip ||
    !/^9[12]/.test(zip[1]) ||
    clean(row.situs_fraction) ||
    clean(row.situs_building) ||
    clean(row.nucleus_situs_thru_fractn) ||
    (row.nucleus_situs_from_nbr && row.nucleus_situs_from_nbr !== row.situs_address) ||
    (row.nucleus_situs_thru_nbr && row.nucleus_situs_thru_nbr !== row.situs_address) ||
    (unit && placeholder.test(unit))
  )
    throw Error('Missing or ambiguous parcel situs')
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
    street_name: street,
    street_pre_directional_text: dir(row.situs_pre_dir),
    street_post_directional_text: dir(row.situs_post_dir),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}

function requestFor(input, name) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (hits.length !== 1 || hits[0].request.method !== 'GET' || !input.capture_documents[name])
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    throw Error('Invalid parcel source')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn_8='${row.apn.slice(0, 8)}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const siteAddress = address(row)

  const exhibits = input.captures.captures.filter((c) => /^exhibit-\d{4}-\d{7}$/.test(c.name))
  if (exhibits.length !== 1 || !exhibitUrl.test(request(exhibits[0].name).url))
    throw Error('Expected a Council exhibit')
  const exhibit = exhibits[0]
  const { apn, id, amount, agency, recorded, signed } = exhibitFacts(readCaptureBytes(exhibit.name))
  if (!row.apn.startsWith(apn) || 'exhibit-' + id !== exhibit.name)
    throw Error('Exhibit APN or deed mismatch')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)

  await writeJson('loan', {
    loan_identifier: '06073:' + id,
    recording_date: recorded,
    loan_amount: amount,
    note_date: signed,
    note_amount: null,
    lender_name: agency ? 'Redevelopment Agency of the City of San Diego' : null,
    mortgage_type: agency ? 'LocalAgency' : null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('parcel', { parcel_identifier: row.apn })
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: id })
  const exhibitSource = await source(exhibit.name)
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('loan_has_source_http_request', 'loan', exhibitSource)
  await link('deed_has_source_http_request', 'deed', exhibitSource)
}
