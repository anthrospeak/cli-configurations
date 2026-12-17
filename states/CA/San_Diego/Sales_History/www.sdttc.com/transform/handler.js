const reportPattern =
  /^https:\/\/www\.sdttc\.com\/content\/dam\/ttc\/docs\/(?:taxcollection\/)?final[-_]?report[-_]?of[-_]?sale[-_a-z0-9]+\.pdf$/i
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
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const siteAddress = address(row)
  const center = data.features[0].centroid
  if (
    !Number.isFinite(center?.x) ||
    !Number.isFinite(center?.y) ||
    data.spatialReference?.wkid !== 4326 ||
    query.multiValueQueryString.outSR?.join() !== '4326' ||
    center.x < -118 ||
    center.x > -116 ||
    center.y < 32 ||
    center.y > 34
  )
    throw Error('Missing geographic centroid')
  if (!reportPattern.test(request('sales').url)) throw Error('Invalid sale source')
  const matches = Array.from(soldRows(readCaptureBytes('sales'))).filter((s) => s.apn === row.apn)
  if (matches.length !== 1)
    throw Error('Expected one completed sale of the requested parcel in this report')
  const sale = matches[0]

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  const property = {
    parcel_identifier: row.apn,
    property_type: 'LandParcel',
    property_legal_description_text: row.legldesc?.trim() || null,
    subdivision: row.subname?.trim() || null,
    number_of_units: Number.isInteger(row.unitqty) && row.unitqty > 0 ? row.unitqty : null,
  }
  if (Number.isInteger(row.total_lvg_area) && row.total_lvg_area > 0 && row.total_lvg_area < 99999)
    property.build_status = 'Improved'
  await writeJson('property', property)
  await writeJson('location', {
    longitude: center.x,
    latitude: center.y,
    township: null,
    range: null,
    section: null,
    block: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', parcelSource)
  await link('property_has_source_http_request', 'property', parcelSource)

  const salesSource = await source('sales')
  await writeJson('file', {
    name: 'San Diego County Treasurer-Tax Collector final report of sale',
    original_url: request('sales').url,
    file_format: 'pdf',
  })
  await writeJson('sales_history', {
    ownership_transfer_date: sale.date,
    purchase_price_amount: sale.price,
  })
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
  await link('file_has_source_http_request', 'file', salesSource)
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_source_http_request', 'sales_history', salesSource)
}
