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
    throw invalidSourceRecord;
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
  if (!/^(?!0+$)\d{6}[ A-Z0-9]{6}[A-Z0-9]$/.test(id)) throw invalidSourceRecord;
  const site = street(one(308, 105, 129).replace(/\s+/g, ' '))
  const use = one(308, 140, 174)
  if (!/^\d{4} - /.test(use) || (/^04/.test(use) && !site.unit_identifier))
    throw invalidSourceRecord;
  return { id, site, use, column, one, cells }
}
function amount(text) {
  if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)(?:\.\d{2})?$/.test(text))
    throw Error('Invalid printout currency')
  return Number(text.slice(1).replaceAll(',', ''))
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const { id, site, use, column, one, cells } = reportFields(readCaptureBytes('report'))
  const url = 'https://search.leonpa.gov/Property/DetailsPdf/' + encodeURIComponent(id)
  const captures = input.captures.captures,
    request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 2 ||
    input.captures.sourceUrl !== url ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  await emit('normalized_address', site)
  // Only Location establishes situs. The other street and locality belong to the owner.
  const legal =
    column(308, 180, 237)
      .map((c) => c.value)
      .join(' ') || null
  const subdivision =
    column(39, 242, 270)
      .map((c) => c.value)
      .join(' ') || undefined
  const code = use.slice(0, 4)
  const type = {
    '0100': 'SingleFamily',
    '0200': 'MobileHome',
    '0400': 'Condominium',
    '0000': 'VacantLand',
    '0700': 'MiscellaneousResidential',
  }[code]
  await emit('property', {
    parcel_identifier: id,
    property_type: type || 'LandParcel',
    property_legal_description_text: legal,
    subdivision: subdivision === 'UNPLATTED LAND' ? undefined : subdivision,
    property_usage_type: type ? 'Residential' : undefined,
    structure_form: code === '0200' ? 'MobileHome' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const section = legal?.match(/^(?:SECTION )?(\d{1,2}) T?(\d{1,2}[NS]) R?(\d{1,2}[EW])\b/)
  const lot = legal?.match(/\bLOT ([A-Z0-9]+)\b(?![-,]| AND )/)?.[1] || null
  const block = legal?.match(/\bBLOCK ([A-Z0-9]+)\b(?![-,]| AND )/)?.[1] || null
  if (section || lot || block) {
    await emit('location', {
      section: section?.[1] || null,
      township: section?.[2] || null,
      range: section?.[3] || null,
      lot,
      block,
    })
    await link('property_has_location', 'property', 'location')
  }
  async function file(ref) {
    await emit('file', { name: 'Leon Parcel Details ' + id + ' ' + ref, original_url: url })
    await link('property_has_file', 'property', 'file')
  }
  function table(xs, lo, hi) {
    const rows = column(xs[0], lo, hi)
    if (!rows.length || cells.filter((c) => c.y >= lo && c.y <= hi).length !== xs.length * rows.length)
      throw invalidSourceRecord;
    return rows.map(({ y }) => xs.map((x) => one(x, y - 3, y + 3)))
  }
  const years = table([38, 92, 189, 287, 379, 484], 515, 568)
  const authorities = table([38, 204, 269, 349, 421, 502], 617, 740)
  const current = one(184, 580, 607)
  const byName = new Map()
  for (const [name, mills, market, assessed, exempt, taxable] of authorities) {
    const data = {
      rate: Number(mills),
      market: amount(market),
      assessed: amount(assessed),
      exempt: amount(exempt),
      taxable: amount(taxable),
    }
    if (byName.has(name) || !/^\d+\.\d+$/.test(mills) || data.assessed - data.exempt !== data.taxable)
      throw Error('Inconsistent authority row')
    byName.set(name, data)
  }
  const county = byName.get('Leon County'),
    school = byName.get('School - State Law'),
    city = byName.get('City of Tallahassee')
  if (
    !county ||
    !school ||
    school.taxable !== byName.get('School - Local Board')?.taxable ||
    current !== years[0][0]
  )
    throw invalidSourceRecord;
  await file('certified values ' + years.map((row) => row[0]).join(', '))
  for (const [i, [year, land, building, total, savings, classified]] of years.entries()) {
    if (
      !/^(?:19|20)\d\d$/.test(year) ||
      +year !== +current - i ||
      amount(classified) > amount(total) ||
      (!i && [...byName.values()].some((a) => a.market !== amount(total)))
    )
      throw invalidSourceRecord;
    const key = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: +year,
        property_land_amount: amount(land),
        property_building_amount: amount(building),
        property_market_value_amount: amount(total),
        homestead_cap_loss_amount: amount(savings),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        ...(!i
          ? {
              property_assessed_value_amount: county.assessed,
              property_exemption_amount: county.exempt,
              county_taxable_value_amount: county.taxable,
              property_taxable_value_amount: county.taxable,
              school_taxable_value_amount: school.taxable,
              city_taxable_value_amount: city?.taxable,
              millage_rate: Number([...byName.values()].reduce((a, b) => a + b.rate, 0).toFixed(5)),
            }
          : {}),
      },
      key,
    )
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
  for (const [i, [name]] of authorities.entries()) {
    const key = 'tax_authority_' + (i + 1)
    const category =
      name === 'Leon County'
        ? 'County'
        : name === 'City of Tallahassee'
          ? 'Municipal'
          : /^School -/.test(name)
            ? 'School District'
            : name === 'NW FL Water Management'
              ? 'Water District'
              : null
    await emit(
      'tax_authority',
      { authority_name: name, authority_category: category, authority_account_identifier: null },
      key,
    )
    // The CLI permits a single authority edge per relationship. Each levy retains its own source link.
    if (name === 'Leon County') await link('property_has_tax_authority', 'property', key)
    if (name === 'Leon County') await link('tax_has_authority', 'tax_' + current, key)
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
