const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

const url = 'https://taxbills.nola.gov/api/query'
function query(id) {
  if (typeof id !== 'string' || !/^[1-9]\d[\dW]\d{6}$/.test(id))
    throw invalidSourceRecord;
  return { text: [id] }
}
function situs(line) {
  // Condo units follow the street suffix on the printed Property Location.
  const m = /^(.+ (?:ST|AV|AVE|DR|PL|BLVD|RD|LN|CT)) ([A-Z]*\d+[A-Z]*)$/.exec(clean(line))
  return address(m ? m[1] : line, null, null, m?.[2])
}
function bills(data, id) {
  if (!Array.isArray(data.data) || !data.count || data.count !== data.data.length)
    throw Error('Missing or incomplete tax bills')
  // Personal-property (B1) and real-estate (R1) accounts can share
  // the same number. Only R1 real-estate bills belong to this history.
  if (
    data.data.some((a) =>
      a.FormType === 'B1'
        ? ![id, id + 'P'].includes(a.ACCOUNT)
        : a.FormType !== 'R1' || a.ACCOUNT !== id,
    )
  )
    throw invalidSourceRecord;
  const rows = data.data.filter((a) => a.FormType === 'R1')
  if (!rows.length) throw invalidSourceRecord;
  const urls = new Set(),
    site = situs(rows[0].Property)
  return rows.map((a) => {
    if (
      a.ACCOUNT !== id ||
      !/^20\d\d$/.test(a.TaxYear) ||
      !/^R\d$/.test(a.FormType) ||
      !new RegExp('^' + id + '(?:_\\d+)?\\.pdf$').test(a.FILENAME) ||
      JSON.stringify(situs(a.Property)) !== JSON.stringify(site)
    )
      throw invalidSourceRecord;
    const href = 'https://taxbills.nola.gov/pdfs/' + a.TaxYear + '/' + a.FILENAME
    if (urls.has(href)) throw Error('Duplicate tax file')
    urls.add(href)
    return { site, href, year: Number(a.TaxYear), line: clean(a.Property) }
  })
}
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
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(
        0,
        nc,
      ))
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
          131, 163, 195, 227, 258,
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
  // The ASCII85 encoder may add zero padding after the Adler checksum.
  const end = Math.ceil(pos / 8) + 4
  if (bytes.length - end > 3 || bytes.slice(end).some(Boolean))
    throw Error('Unexpected stream padding')
  bytes = bytes.slice(0, end)
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// New Orleans Treasury uses two encodings, subset fonts with ToUnicode
// maps and ASCII85 compressed WinAnsi text. Read the two bill pages in order.
function ascii85(s) {
  s = s.replace(/\s/g, '')
  if (!s.endsWith('~>')) throw Error('Incomplete ASCII85')
  const out = []
  let n = 0,
    k = 0
  function flush() {
    if (n > 0xffffffff || k < 2) throw Error('Invalid ASCII85 group')
    for (let i = 0; i < k - 1; i++) out.push((n >>> (24 - 8 * i)) & 255)
    n = k = 0
  }
  for (const c of s.slice(0, -2)) {
    if (c === 'z' && !k) {
      out.push(0, 0, 0, 0)
      continue
    }
    if (c < '!' || c > 'u') throw Error('Bad ASCII85')
    n = n * 85 + c.charCodeAt(0) - 33
    if (++k === 5) flush()
  }
  if (k) {
    for (let j = k; j < 5; j++) n = n * 85 + 84
    flush()
  }
  return out
}
function pages(bytes) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf)) throw Error('Incomplete tax bill')
  function obj(id) {
    const key = '\n' + id + ' 0 obj',
      start = pdf.indexOf(key),
      end = pdf.indexOf('\nendobj', start)
    if (start < 0 || end < 0 || pdf.lastIndexOf(key) !== start)
      throw Error('Invalid PDF object ' + id)
    return pdf.slice(start + key.length, end)
  }
  function stream(id) {
    const body = obj(id),
      m = /\/Length\s+(\d+)\s*>>\s*stream\r?\n/.exec(body)
    if (!m || !body.includes('/FlateDecode')) throw Error('Unsupported stream ' + id)
    const pos = m.index + m[0].length,
      raw = body.slice(pos, pos + Number(m[1]))
    if (!/^\s*endstream\s*$/.test(body.slice(pos + raw.length)))
      throw Error('Invalid stream length')
    return inflate(
      body.includes('/ASCII85Decode') ? ascii85(raw) : Array.from(raw, (c) => c.charCodeAt(0)),
    )
  }
  const kids = /\/Count 2\s+\/Kids \[ (\d+) 0 R (\d+) 0 R \]/.exec(obj(1))
  if (!kids) throw Error('Expected two bill pages')
  return kids.slice(1).map((num) => {
    const page = obj(num),
      src = stream(/\/Contents (\d+) 0 R/.exec(page)?.[1])
    const fonts = /\/Font (\d+) 0 R/.exec(page),
      maps = {}
    if (fonts)
      for (const [, name, n] of obj(fonts[1]).matchAll(/\/(R\d+) (\d+) 0 R/g)) {
        const cmap = stream(/\/ToUnicode (\d+) 0 R/.exec(obj(n))?.[1])
        const table = (maps[name] = {})
        for (const [, start, end, code] of cmap.matchAll(
          /<([\da-f]{2})><([\da-f]{2})><([\da-f]{4})>/gi,
        )) {
          for (let i = parseInt(start, 16); i <= parseInt(end, 16); i++)
            table[i] = String.fromCharCode(parseInt(code, 16) + i - parseInt(start, 16))
        }
      }
    const items = []
    let font = '',
      part = ''
    for (const t of src.matchAll(/\/(\w+) [\d.]+ Tf|\(((?:\\[\s\S]|[^()\\])*)\)|(Tj\b|TJ\b|')/g)) {
      if (t[1]) font = t[1]
      else if (t[2] != null) {
        const raw = t[2].replace(/\\([0-7]{1,3}|.)/gs, (_, c) =>
          /^[0-7]/.test(c)
            ? String.fromCharCode(parseInt(c, 8))
            : { r: '\r', n: '\n', t: '\t', b: '\b', f: '\f' }[c] || c,
        )
        for (const c of raw) part += fonts ? (maps[font]?.[c.charCodeAt(0)] ?? '�') : c
      } else {
        if (part.trim()) items.push(part.trim().replace(/\s+/g, ' '))
        part = ''
      }
    }
    return items
  })
}
function field(page, label, offset = 1) {
  const i = page.indexOf(label)
  if (i < 0 || i !== page.lastIndexOf(label) || !page[i + offset])
    throw Error('Missing or ambiguous ' + label)
  return page[i + offset]
}
function amount(s) {
  if (!/^(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d{2})?$/.test(s)) throw Error('Invalid bill amount ' + s)
  return Number(s.replaceAll(',', ''))
}
function assessment(bytes, id, { year, line }) {
  const [a, b] = pages(bytes)
  if (
    !a.join(' ').startsWith('CITY OF NEW ORLEANS ' + year + ' Original Real Estate Tax Bill') ||
    field(a, 'TAX BILL NO') !== id ||
    field(b, 'Tax Bill No:') !== id ||
    field(b, 'Tax Payment at Work', -1) !== String(year) ||
    clean(field(a, 'PROPERTY LOCATION')) !== line ||
    clean(field(b, 'Property Location:')) !== line
  )
    throw invalidSourceRecord;
  const land = amount(field(a, 'LAND ASSESSMENT')),
    building = amount(field(a, 'IMPROVEMENT ASSESSMENT', 2)),
    exempt = amount(field(a, 'HOMESTEAD EXEMPTION'))
  const start = a.indexOf('LEGAL DESCRIPTION') + 1,
    stop = a.findIndex((x) => x.startsWith('Mortgage lenders'))
  if (!start || stop <= start || stop - start > 8) throw Error('Ambiguous legal block')
  const legal = a.slice(start, stop).join(' ')
  if (legal.includes('�')) throw Error('Unknown legal glyph')
  // Read the current-year Real Estate Tax/Lien column. Never use balance,
  // penalties, total due, district fees or other years' charges as annual tax.
  // Values are printed by column. A prior-year rollup may omit the
  // delinquent date. Only a single year can receive a separate charge.
  function detail(page, marker) {
    const section = page.join(' ').split(marker).at(-1).split('Period')[0].trim()
    const m =
      /^((?:\d\d\/\d\d\/\d{4} )+)([\d,]+\.\d\d(?: [\d,]+\.\d\d)*) *([A-Z -]+?) *(\d{4}(?: (?:- )?\d{4})*)$/.exec(
        section,
      )
    if (!m) throw Error('Unrecognized annual detail ' + year)
    const values = m[2].split(' '),
      types = m[3].replaceAll('REAL ESTATE', 'REAL_ESTATE').trim().split(' '),
      years = m[4].replaceAll(' - ', '-').split(' ')
    if (
      years.length * 6 !== values.length ||
      types.length !== years.length ||
      m[1].trim().split(' ').length !== years.filter((y) => !y.includes('-')).length
    )
      throw invalidSourceRecord;
    const charges = {}
    for (const [i, period] of years.entries()) {
      if (types[i] !== 'REAL_ESTATE') continue
      const [y, to] = period.split('-')
      if (to && to !== y) throw Error('Multiple years in tax line')
      if (charges[y] != null || Number(y) > year || Number(y) < 1900)
        throw invalidSourceRecord;
      charges[y] = amount(values[i])
    }
    return charges
  }
  const charges = detail(a, /This bill reflects payments through \d\d\/\d\d\/\d{4}/),
    yearly = charges[year]
  if (
    JSON.stringify(charges) !== JSON.stringify(detail(b, 'Bill No:')) ||
    yearly !== amount(field(b, 'TOTAL')) ||
    exempt > land + building
  )
    throw invalidSourceRecord;
  return {
    legal,
    charges,
    tax: {
      tax_year: year,
      property_assessed_value_amount: land + building,
      property_land_amount: land,
      property_building_amount: building,
      property_exemption_amount: exempt,
      yearly_tax_amount: yearly,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, ref, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, ref)
    return name
  }
  async function source(key, href, q) {
    const cap = caps.find((c) => c.name === key),
      req = cap?.request
    if (
      req?.url !== href ||
      req.method !== 'GET' ||
      req.body != null ||
      JSON.stringify(req.multiValueQueryString) !== JSON.stringify(q)
    )
      throw Error('Unexpected tax request')
    const ref = 'source_http_request_' + key
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[key])
    return ref
  }
  const id = caps.find((c) => c.name === 'index')?.request?.multiValueQueryString?.text?.[0]
  const index = await source('index', url, query(id))
  const rows = bills(JSON.parse(readCaptureBytes('index').toString()), id)
  if (caps.length !== rows.length + 1) throw invalidSourceRecord;
  const seen = new Map(),
    history = new Map()
  let linked = false
  await emit('normalized_address', rows[0].site, index)
  const entries = [...rows.entries()].sort((a, b) => b[1].year - a[1].year)
  for (const [i, row] of entries) {
    const key = 'bill' + i,
      ref = await source(key, row.href)
    const result = assessment(readCaptureBytes(key), id, row),
      { legal, tax } = result
    if (!seen.size) {
      await emit(
        'property',
        {
          parcel_identifier: id,
          property_type: row.site.unit_identifier ? 'Unit' : 'LandParcel',
          property_legal_description_text: legal,
        },
        ref,
      )
      await link('property_has_source_http_request', 'property', index)
      await link('property_has_address', 'property', 'normalized_address')
      const single = (re) => {
        const matches = [...legal.matchAll(re)]
        return matches.length === 1 ? matches[0][1] : null
      }
      await emit(
        'location',
        {
          block: single(/\bSQ(?:UARE)?\s+([A-Z\d-]+)\b/g),
          lot: /\bLOTS?\s+[A-Z\d-]+\s*(?:[&,/]|AND\b|OR\b|THRU\b|PT\b)/.test(legal)
            ? null
            : single(/\bLOT\s+([A-Z\d]+(?:-[A-Z\d]+)*)(?=\s|$)/g),
          township: null,
          range: null,
          section: null,
        },
        ref,
      )
      await link('property_has_location', 'property', 'location')
      await emit(
        'tax_authority',
        {
          authority_name: 'City of New Orleans',
          authority_category: 'Municipal',
          authority_account_identifier: null,
        },
        ref,
      )
      await link('property_has_tax_authority', 'property', 'tax_authority')
    }
    await link('normalized_address_has_source_http_request', 'normalized_address', ref)
    const name = 'tax_' + row.year
    if (seen.has(row.year)) {
      if (JSON.stringify(result) !== seen.get(row.year))
        throw invalidSourceRecord;
      await link('tax_has_source_http_request', name, ref)
    } else {
      await emit('tax', tax, ref, name)
      await link('property_has_tax', 'property', name)
      if (!seen.size) await link('tax_has_authority', name, 'tax_authority')
      if (tax.property_exemption_amount > 0) {
        const e = await emit(
          'tax_exemption',
          {
            tax_year: row.year,
            exemption_type: 'Homestead',
            exemption_value: tax.property_exemption_amount,
          },
          ref,
          'tax_exemption_' + row.year,
        )
        if (!linked) await link('tax_has_exemptions', name, e)
        linked = true
      }
      seen.set(row.year, JSON.stringify(result))
    }
    const file = await emit(
      'file',
      {
        name: 'City of New Orleans ' + row.year + ' Original Real Estate Tax Bill',
        original_url: row.href,
      },
      ref,
      'file_' + key,
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', name, file)
    for (const [y, value] of Object.entries(result.charges)) {
      if (Number(y) === row.year) continue
      if (!history.has(Number(y))) history.set(Number(y), [])
      history.get(Number(y)).push({ value, file, ref })
    }
  }
  for (const [year, items] of history) {
    const name = 'tax_' + year
    const original = seen.has(year) ? JSON.parse(seen.get(year)).tax.yearly_tax_amount : null
    if (items.some((x) => x.value !== (original ?? items[0].value)))
      throw Error('Inconsistent tax history ' + year)
    if (original === null) {
      await writeJson(name, {
        tax_year: year,
        yearly_tax_amount: items[0].value,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
      await link('property_has_tax', 'property', name)
    }
    for (const { ref, file } of items) {
      await link('tax_has_source_http_request', name, ref)
      await link('tax_has_file', name, file)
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
