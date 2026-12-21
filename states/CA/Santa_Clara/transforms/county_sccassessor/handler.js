// These county reports have text layers. Read their exact digits, including
// cents and APN zeros. QuickJS has no zlib. Decode only the bounded Flate
// streams used by these reports, failing closed on other PDF layouts.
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

function* reportPages(bytes) {
  const pdf = binaryString(bytes)
  const pageIds = new Set(Array.from(pdf.matchAll(/\/Contents\s+(\d+) 0 R/g), (m) => m[1]))
  if (
    !pdf.startsWith('%PDF-') ||
    !/%%EOF\s*$/.test(pdf) ||
    pageIds.size !== (pdf.match(/\/Type\s*\/Page\b/g) ?? []).length ||
    pageIds.size !== Number(/\/Count\s+(\d+)/.exec(pdf)?.[1])
  )
    throw Error('Missing or incomplete report pages')
  const streams =
    /(\d+) 0 obj\s*<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g
  for (const match of pdf.matchAll(streams)) {
    if (!pageIds.delete(match[1])) continue
    const start = match.index + match[0].length
    yield inflate(bytes.slice(start, start + Number(match[2])))
  }
  if (pageIds.size) throw Error('Unsupported assessment report page')
}

// The Assessor uses embedded Arial CID subsets. Decode only glyphs with an
// explicit Unicode mapping. Standard space and NBSP share a glyph.
function pages(bytes) {
  const raw = binaryString(bytes)
  const chars = new Map()
  for (const ranges of raw.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of ranges[1].matchAll(/<([a-f0-9]{4})> <([a-f0-9]{4})> <([a-f0-9]{4})>/gi)) {
      const [start, end, base] = m.slice(1).map((v) => parseInt(v, 16))
      if (end - start > 2048) throw Error('Unsupported glyph range')
      for (let n = start; n <= end; n++) {
        const c = String.fromCharCode(base + n - start).replace(/\u00a0/g, ' ')
        if (chars.has(n) && chars.get(n) !== c) throw Error('Conflicting PDF fonts')
        chars.set(n, c)
      }
    }
  }
  return Array.from(reportPages(bytes), (stream) => {
    const parts = []
    for (const m of stream.matchAll(/<([\da-f]+)> Tj/gi)) {
      if (m[1].length % 4) throw Error('Incomplete PDF glyph')
      parts.push(
        m[1]
          .match(/..../g)
          .map((v) => {
            const value = chars.get(parseInt(v, 16))
            if (value === undefined) throw Error('Unmapped PDF glyph')
            return value
          })
          .join(''),
      )
    }
    return clean(parts.join(' '))
  })
}

function isoDate(date) {
  const [m, d, y] = date.split('/')
  const iso = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}
function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
}

// Read only a single street and postal locality. Unknown formats fail rather
// than consuming another situs, a trailing address line or the mailing block.
function address(site) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9.' -]+?) (AV|AVE|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|WY|WAY|BLVD|BOULEVARD|CIR|PL|TER|LOOP|PKWY|HWY|TRL|CMN|SQ|PLZ|EXPY|ALY|PATH|PARK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))? (CAMPBELL|CUPERTINO|GILROY|LOS ALTOS HILLS|LOS ALTOS|LOS GATOS|MILPITAS|MONTE SERENO|MORGAN HILL|MOUNTAIN VIEW|PALO ALTO|SAN JOSE|SANTA CLARA|SARATOGA|SUNNYVALE|STANFORD|SAN MARTIN|ALVISO|NEW ALMADEN|REDWOOD ESTATES)(?: CA)? (9[45]\d{3})(?:-(\d{4}))?$/.exec(
      clean(site).toUpperCase(),
    )
  if (!match) throw Error('Missing or ambiguous situs')
  const [, number, pre, street, token, post, unit, city, zip, ext] = match
  if (
    !/[A-Z]/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNK|UNKNOWN|UNNAMED|PLACEHOLDER|PENDING|NA|UNDETERMINED|NONE|NULL|TBD|UNASSIGNED|VACANT|ADDRESS|UNAVAILABLE|APT|STE|SUITE|UNIT)\b|\b\d{5}\b|\b(?:AV|AVE|ST|RD|DR|LN|CT|WAY|BLVD) \d+\b/.test(
      street,
    ) ||
    (unit && /^(?:0+|NA|UNK|NONE|UNKNOWN|NULL|TBD|-+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      STREET: 'ST',
      ROAD: 'RD',
      DRIVE: 'DR',
      LANE: 'LN',
      COURT: 'CT',
      WY: 'WAY',
      BOULEVARD: 'BLVD',
    }[token] ?? token
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: city,
    county_name: 'Santa Clara',
    state_code: 'CA',
    country_code: 'US',
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip,
    plus_four_postal_code: ext && ext !== '0000' ? ext : null,
  }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'assessment') throw invalidSourceRecord;
  const report = captures[0].request,
    query = report.multiValueQueryString
  const apn = query.ApnValue?.[0]
  if (
    report.url !== 'https://www.sccassessor.org/apps/showPdfSearchResult.aspx' ||
    report.method !== 'GET' ||
    Object.keys(query).length !== 2 ||
    typeof apn !== 'string' ||
    !/^\d{8}$/.test(apn) ||
    apn === '00000000' ||
    query.ApnValue.length !== 1 ||
    query.SType?.length !== 1 ||
    query.SType[0] !== 'rp'
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const texts = pages(await readCaptureBytes('assessment'))
  const title =
    /^Property Information \(APN: (\d{3}-\d{2}-\d{3})\) Situs Address \(es\) : (.+?) Mailing Address:/i.exec(
      texts[0],
    )
  if (title?.[1].replace(/-/g, '') !== apn || texts.length < 2)
    throw invalidSourceRecord;
  const full = texts.join(' ')
  if (
    (full.match(/\bAPN:/gi) ?? []).length !== 1 ||
    (full.match(/Situs Address/gi) ?? []).length !== 1 ||
    (full.match(/Mailing Address:/gi) ?? []).length !== 1
  )
    throw invalidSourceRecord;
  const addr = address(title[2])
  const annual = new Set()
  const assessments = new Map(),
    sales = new Map()
  for (const [i, text] of texts.entries()) {
    for (const heading of [
      'Document No:',
      'Document Type:',
      'Transfer Date:',
      'TAX RATE AREA INFORMATION',
      'VALUE INFORMATION',
      'Land:',
      'DISCLAIMER:',
    ]) {
      if (text.split(heading).length !== 2) throw Error('Missing or duplicate ' + heading)
    }
    const info =
      /Document No: (\d+) Document Type: (.+?) Transfer Date: (\d{1,2}\/\d{1,2}\/\d{4}) Tax Default Date:/.exec(
        text,
      )
    if (!info || /^0+$/.test(info[1]))
      throw Error('Incomplete transfer information on page ' + (i + 1))
    const sale = { instrument: info[1], type: info[2], date: isoDate(info[3]) }
    if (
      sales.has(sale.instrument) &&
      JSON.stringify(sales.get(sale.instrument)) !== JSON.stringify(sale)
    )
      throw invalidSourceRecord;
    sales.set(sale.instrument, sale)
    const areaInfo =
      /TAX RATE AREA INFORMATION (\d{3}-\d{3}) (.+?) VALUE INFORMATION \(Assessed Information as of \d+\/\d+\/(\d{4})\)/.exec(
        text,
      )
    if (!areaInfo) throw Error('Tax rate area mismatch')
    if ((areaInfo[2].match(/\bCity: /g) ?? []).length > 1)
      throw Error('Ambiguous municipal district')
    const year = Number(areaInfo[3])
    if (
      i === 0
        ? !text.includes('Current Information Assessed Value')
        : !text.startsWith(year + ' Assessed Value')
    )
      throw invalidSourceRecord;
    if (i && annual.has(year)) throw invalidSourceRecord;
    if (i) annual.add(year)
    const table = text.split('Land: ')[1]?.split(' DISCLAIMER:')[0]
    const columns =
      /^\$([\d,]+) Fixtures: \$([\d,]+) Homeowner: \$([\d,]+) Improvements: \$([\d,]+) Structure: \$([\d,]+) Other: \$([\d,]+) Personal Property: \$([\d,]+) Total: \$([\d,]+) Total: \$([\d,]+) Total: \$([\d,]+) \$([\d,]+)$/.exec(
        table,
      )
    if (!columns) throw Error('Unexpected assessment columns')
    const amounts = columns.slice(1).map((v) => {
      if (!/^(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(v)) throw Error('Invalid roll amount')
      const amount = Number(v.replace(/,/g, ''))
      if (!Number.isSafeInteger(amount)) throw invalidSourceRecord;
      return amount
    })
    const [
      land,
      fixtures,
      homeowner,
      building,
      structure,
      other,
      personal,
      real,
      business,
      exempt,
      net,
    ] = amounts
    if (
      real !== land + building ||
      business !== fixtures + structure + personal ||
      exempt !== homeowner + other ||
      net !== real + business - exempt
    )
      throw Error('Unbalanced roll table on page ' + (i + 1))
    const entry = {
      year,
      fixtures,
      structure,
      personal,
      land,
      building,
      homeowner,
      other,
      real,
      business,
      exempt,
      net,
      area: areaInfo[1],
      districts: areaInfo[2],
    }
    if (assessments.has(year) && JSON.stringify(assessments.get(year)) !== JSON.stringify(entry))
      throw invalidSourceRecord;
    assessments.set(year, entry)
  }
  // The City district on the current roll is distinct from the postal city.
  const municipality =
    /^City: (.+?)(?= (?:Unified School|Elem\. School|High School|Comm\. College|Air Quality Mgmt\.|County Water|Water-misc\.|Redevelopment): )/.exec(
      assessments.values().next().value.districts,
    )?.[1]
  if (
    municipality &&
    /^[A-Za-z '-]+$/.test(municipality) &&
    !/^(?:unknown|none|unincorporated|tbd|null)$/i.test(municipality)
  )
    addr.municipality_name = municipality.toUpperCase()
  const assessor = 'source_http_request_assessment'
  await writeJson(assessor, report)
  await link(
    'source_http_request_has_source_document',
    assessor,
    input.capture_documents.assessment,
  )
  await writeJson('normalized_address', addr)
  await link('normalized_address_has_source_http_request', 'normalized_address', assessor)
  // Required location relationship. No survey references or coordinates are printed.
  await writeJson('location', { township: null, range: null, section: null, block: null })
  await link('location_has_source_http_request', 'location', assessor)
  const property = {
    parcel_identifier: apn,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (assessments.values().next().value.building > 0) property.build_status = 'Improved'
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', assessor)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await writeJson('file', {
    name: 'Santa Clara County property assessment report ' + apn,
    file_format: 'pdf',
    original_url: report.url + '?ApnValue=' + apn + '&SType=rp',
  })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', assessor)
  await writeJson('parcel', { parcel_identifier: apn })
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', assessor)
  for (const sale of sales.values()) {
    const id = 'sales_history_' + sale.instrument,
      deed = 'deed_' + sale.instrument
    await writeJson(id, { ownership_transfer_date: sale.date })
    await link('property_has_sales_history', 'property', id)
    await link('sales_history_has_source_http_request', id, assessor)
    if (/\bDEED\b/.test(sale.type)) {
      const kind = {
        'GRANT DEED': 'Grant Deed',
        'TRUSTEES DEED': "Trustee's Deed",
        'QUITCLAIM DEED': 'Quitclaim Deed',
      }[sale.type]
      await writeJson(deed, {
        instrument_number: sale.instrument,
        ...(kind && { deed_type: kind }),
      })
      await link('sales_history_has_deed', id, deed)
      await link('deed_has_source_http_request', deed, assessor)
      await link('deed_has_file', deed, 'file')
    }
  }
  const jurisdictions = new Map()
  for (const entry of assessments.values()) {
    const { year, land, building, real, business, exempt, net } = entry
    const id = 'tax_' + year
    await writeJson(id, {
      tax_year: year,
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: real + business,
      property_exemption_amount: exempt,
      property_taxable_value_amount: net,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', id)
    await link('tax_has_source_http_request', id, assessor)
    const category = {
      City: 'Municipal',
      'Unified School': 'School District',
      'Elem. School': 'School District',
      'High School': 'School District',
      'Comm. College': 'Community College District',
      'Air Quality Mgmt.': 'Special District',
      'County Water': 'Water District',
      'Water-misc.': 'Water District',
      Redevelopment: null,
    }
    const label =
      /(?:^| )(City|Unified School|Elem\. School|High School|Comm\. College|Air Quality Mgmt\.|County Water|Water-misc\.|Redevelopment): /g
    const parts = entry.districts.split(label)
    if (
      parts[0] ||
      parts.length < 3 ||
      parts.some((part, i) => i > 0 && i % 2 === 0 && (!part || part.includes(':')))
    )
      throw Error('Unrecognized tax district layout')
    for (let k = 1; k < parts.length; k += 2) {
      const name = parts[k] + ': ' + parts[k + 1]
      if (!jurisdictions.has(name)) {
        const key = 'tax_jurisdiction_' + jurisdictions.size
        jurisdictions.set(name, key)
        await writeJson(key, { jurisdiction_type: category[parts[k]], jurisdiction_name: name })
        await link('tax_jurisdiction_has_source_http_request', key, assessor)
      }
      await link('tax_has_tax_jurisdiction', id, jurisdictions.get(name))
    }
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
