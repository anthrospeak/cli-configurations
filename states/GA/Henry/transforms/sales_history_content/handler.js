const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')

function addressFor(number, name, type, unit = null, pre = null, post = null) {
  const suffix = suffixes.find(x => x.toUpperCase() === type)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
      /\b(?:UNK|UNKNOWN|UNKN|NO NAME|NONAME|NO STREET|UNASSIGNED|UNNAMED|UNAVAILABLE|VACANT|PENDING|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|N A|NA|TBA|UNDETERMINED|UNADDRESSED|UNDEFINED|LOT|UNIT|APT|SUITE|STE)\b/.test(name) ||
      !/[A-Z]/.test(name) || /^(?:X+|T\.?B\.?D\.?|N\.?A\.?)$/.test(name) || !suffix)
    throw invalidSourceRecord;
  return {
    street_number: number, street_name: name, street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post, unit_identifier: unit,
    city_name: null, postal_code: null, plus_four_postal_code: null, route_number: null,
    county_name: 'Henry', state_code: 'GA', country_code: 'US',
  }
}

async function evidence({ input, writeJson, writeRelationship }, capture) {
  const link = (type, from, to) => writeRelationship({ type, name: type + '_' + from + '_' + to, from, to })
  const cite = async (name, type = name) => link(type + '_has_source_http_request', name, 'source_http_request')
  await writeJson('source_http_request', capture.request)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name])
  return { link, cite }
}

// Henry publishes its annual sale table as a tagged PDF. The CLI has no zlib
// module. Decode the bounded Flate streams directly to retain parcel digits,
// zero prices, and repeated transfers without OCR'ing the entire county.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || (bytes[1] & 32)) throw Error('Unexpected PDF compression')
  let cursor = 2, bits = 0, count = 0
  const output = new Uint8Array(512 * 1024)
  let length = 0
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream')
      bits |= bytes[cursor++] << count
      count += 8
    }
    const value = bits & ((1 << width) - 1)
    bits >>>= width
    count -= width
    return value
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths)
    const table = new Uint32Array(1 << max)
    let code = 0
    for (let n = 1; n <= max; n++) {
      code <<= 1
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue
        let reversed = 0
        for (let i = 0; i < n; i++) reversed = (reversed << 1) | ((code >> i) & 1)
        for (let i = reversed; i < table.length; i += 1 << n) table[i] = (symbol << 5) | n
        code++
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code')
        bits |= bytes[cursor++] << count
        count += 8
      }
      const entry = table[bits & (table.length - 1)]
      if (!entry) throw Error('Bad Huffman code')
      bits >>>= entry & 31
      count -= entry & 31
      return entry >>> 5
    }
  }
  let final
  do {
    final = read(1)
    const kind = read(2)
    if (kind === 0) {
      read(count % 8)
      const size = read(16)
      if ((size ^ read(16)) !== 65535 || length + size > output.length) throw Error('Bad stored block')
      for (let i = 0; i < size; i++) output[length++] = read(8)
      continue
    }
    let literal, distance
    if (kind === 1) {
      literal = decoder(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths), lengths = []
      while (lengths.length < nl + nd) {
        const symbol = next()
        if (symbol < 16) lengths.push(symbol)
        else {
          const n = symbol === 16 ? 3 + read(2) : symbol === 17 ? 3 + read(3) : 11 + read(7)
          for (let i = 0; i < n; i++) lengths.push(symbol === 16 ? lengths.at(-1) : 0)
        }
      }
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    } else throw Error('Bad block type')
    while (true) {
      const key = literal()
      if (key === 256) break
      if (length >= output.length) throw Error('PDF stream too large')
      if (key < 256) { output[length++] = key; continue }
      const l = key - 257
      const shift = (l >> 2) - 1
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift)
      const d = distance()
      const extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra)
      if (back > length || length + size > output.length || d >= 30 || l > 28) throw Error('Invalid PDF back-reference')
      for (let j = 0; j < size; j++) { output[length] = output[length - back]; length++ }
    }
  } while (!final)
  return output.subarray(0, length)
}

function table(bytes) {
  // Preserve byte offsets in the PDF container. Only page content streams
  // and the font maps use this dictionary, excluding images and object indexes.
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096) pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  const streams = /<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g
  let match, pageCount = 0, content = '', hasMap = false
  while ((match = streams.exec(pdf))) {
    const offset = streams.lastIndex
    streams.lastIndex += Number(match[1])
    const stream = Buffer.from(inflate(bytes.subarray(offset, streams.lastIndex))).toString()
    if (stream.startsWith('/CIDInit')) {
      if (stream.includes('<001D> <002C>') && stream.includes('<0024> <003D> <0041>')) hasMap = true
    } else if (stream.startsWith('/Artifact') || stream.includes('/MCID ')) {
      if (stream.startsWith('/Artifact')) pageCount++
      content += stream
    }
  }
  if (pageCount !== 242 || !hasMap) throw Error('Unknown Henry assessor report layout')
  return content
}

function cell(tag) {
  let value = ''
  for (const hex of tag.matchAll(/<([A-F0-9]+)>/g)) {
    for (let n = 0; n < hex[1].length; n += 4) {
      const code = parseInt(hex[1].slice(n, n + 4), 16)
      // Embedded Lato Identity-H map, including the fi and fl ligatures.
      value += code === 3 ? ' ' : code === 7 ? '$' : code === 216 ? 'fi' : code === 217 ? 'fl' : String.fromCharCode(code + 29)
    }
  }
  return clean(value)
}

function transfers(bytes, id) {
  const content = table(bytes)
  const rows = []
  // Scan complete tags rather than assuming the parcel digits sit in a single
  // glyph run. Some pages group several rows into a tag. Never guess offsets.
  const tags = /\/(\w+) <<\/MCID \d+ >>BDC\s*([\s\S]*?)EMC/g
  let tag
  while ((tag = tags.exec(content))) {
    if (tag[1] !== 'Link') continue
    const parcel = cell(tag[2])
    if (!parcel.split(' ').includes(id)) continue
    if (parcel !== id) throw invalidSourceRecord;
    const fields = []
    for (let i = 0; i < 10; i++) {
      const column = tags.exec(content)
      if (column?.[1] !== 'TD') throw Error('Short assessor row')
      fields.push(cell(column[2]))
    }
    const [situs, date, price, qualification, , , use, , year, heated] = fields
    const when = date.match(/^(\d{1,2})\/(\d{1,2})\/(2025)$/)
    if (!when || !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(price) || !/^(?:Un)?qualified$/i.test(qualification))
      throw invalidSourceRecord;
    const iso = when[3] + '-' + when[1].padStart(2, '0') + '-' + when[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    if (rows.length && rows[0].situs !== situs) throw invalidSourceRecord;
    rows.push({ parcel, situs, date: iso, price: Number(price.slice(1).replace(/,/g, '')), use, year, heated })
  }
  if (!rows.length) throw invalidSourceRecord;
  rows.sort((a, b) => b.date.localeCompare(a.date))
  if (rows[0].date === rows[1]?.date) throw invalidSourceRecord;
  return rows
}

function parseSitus(situs) {
  const words = situs.toUpperCase().split(' ')
  const number = words.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  let unit = null
  if (/^(?:UNIT|APT|STE|SUITE|#)$/.test(words.at(-2))) {
    unit = words.pop()
    words.pop()
    if (!/^(?=.*\d)[A-Z0-9-]+$/.test(unit) || /^0+$/.test(unit)) throw invalidSourceRecord;
  }
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const type = words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  return addressFor(number, words.join(' '), type, unit, pre, post)
}

async function mapPreparedRecord(helpers) {
  const { input, readCaptureBytes, writeJson } = helpers
  const [capture, extra] = input.captures.captures
  const key = capture?.name?.match(/^sales-([a-z0-9]{3}[a-z0-9-][0-9]{8})$/)
  if (extra || !key || capture.request.url !== 'https://content.civicplus.com/api/assets/ga-henrycounty/c6bb7e03-7afa-47f0-b03e-4c5b2b2d5b44')
    throw invalidSourceRecord;
  const rows = transfers(readCaptureBytes(capture.name), key[1].toUpperCase())
  const current = rows[0]
  const address = parseSitus(current.situs)
  const property = { parcel_identifier: current.parcel, property_type: 'LandParcel', property_legal_description_text: null }
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(current.use)) property.property_usage_type = current.use
  if (/^\d{4}$/.test(current.year) && current.year >= 1700 && current.year <= 2026) {
    property.property_structure_built_year = Number(current.year)
    property.build_status = 'Improved'
  }
  if (/^[1-9]\d+$/.test(current.heated)) property.area_under_air = current.heated
  const { link, cite } = await evidence(helpers, capture)
  await writeJson('property', property)
  await writeJson('normalized_address', address)
  await writeJson('file', { original_url: capture.request.url, name: 'Henry County 2025 Sales for 2026', file_format: 'pdf' })
  await link('property_has_address', 'property', 'normalized_address')
  // Sales History requires a location link. The report supplies no PLSS or lot fields.
  await writeJson('location', { township: null, range: null, section: null, block: null })
  await link('property_has_location', 'property', 'location')
  await link('property_has_file', 'property', 'file')
  for (const name of ['property', 'normalized_address', 'file', 'location']) await cite(name)
  // Both direct relationships are singular. Earlier sales remain linked
  // to the same assessor source request and its embedded report.
  for (const [i, row] of rows.entries()) {
    const name = 'sales_history_' + (i + 1)
    await helpers.writeJson(name, { ownership_transfer_date: row.date, purchase_price_amount: row.price })
    if (!i) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, 'file')
    }
    await cite(name, 'sales_history')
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
