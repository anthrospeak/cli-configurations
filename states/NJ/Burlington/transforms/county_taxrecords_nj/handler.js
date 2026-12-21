function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parts(id) {
  ensure(
    typeof id === 'string' &&
      /^03(?:0[1-9]|[1-3]\d|40)_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Burlington PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  const tokens = match[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NW: 'NW',
    NE: 'NE',
    SE: 'SE',
    SW: 'SW',
  }
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    MEWS: 'Mews',
    TER: 'Ter',
    TERRACE: 'Ter',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    HWY: 'Hwy',
    PKWY: 'Pkwy',
    PLAZA: 'Plz',
    PLZ: 'Plz',
    TRL: 'Trl',
    OVAL: 'Oval',
  }
  const post =
    tokens.length > 2 && dirs[tokens.at(-1)] ? dirs[tokens.pop()] : null
  const end =
    tokens.length > 1 && suffix[tokens.at(-1)] ? suffix[tokens.pop()] : null
  const pre = tokens.length > 1 && dirs[tokens[0]] ? dirs[tokens.shift()] : null
  const name = tokens.join(' ')
  ensure(
    /^[A-Z0-9' -]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/^(NA|N A|NOT AVAILABLE|NOT APPLICABLE|TBA|TEST|NO NAME)$/.test(name) &&
      !/^(?:UNKNOWN|NA|NONE|0+)$/.test(unit?.[1] || ''),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Burlington',
    municipality_name: municipality,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_name: name,
    street_suffix_type: end,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Burlington County Board of Taxation public assessment search. The qualifier is part of the key.
const root = 'https://taxrecords-nj.com/pub/'
function request(path, fields) {
  return {
    url: root + 'cgi/' + path + '.cgi',
    method: 'GET',
    multiValueQueryString: Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, [v]]),
    ),
  }
}
const search = (id) =>
  request('inf', { ...parts(id), srch_type: '1', out_type: '1', ms_ln: '10' })
function rows(html) {
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (r) => ({
    cells: Array.from(r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (c) =>
      clean(c[1].replace(/<[^>]*>|&nbsp;?/gi, ' ').replace(/&amp;/g, '&')),
    ),
    href: r[1].match(/<a\s+href=["']?([^"'\s>]+)/i)?.[1],
  }))
}
function result(html, id) {
  const { district, block, lot, qual } = parts(id)
  const hits = rows(html).filter((r) => r.href)
  ensure(
    hits.length === 1 &&
      html.includes('>1 Records Found for District: ' + district + ' '),
    'No unique Burlington parcel',
  )
  const [{ cells: c, href }] = hits
  const key = href.match(/^m4\.cgi\?district=(\d{4})&l02=([A-Z0-9_.-]+M)$/)
  ensure(
    key &&
      key[1] === district &&
      key[2].startsWith(district) &&
      c[1] === block &&
      c[2] === lot &&
      c[3] === qual,
    'Incorrect search result',
  )
  return {
    detail: request('m4', { district, l02: key[2], hist: '1' }),
    street: c[5],
    cls: c[4],
  }
}
function readBoard(html, id, hit) {
  const { district, block, lot, qual } = parts(id)
  const table = rows(html)
  function field(label) {
    const found = table.filter((r) => r.cells.includes(label + ':'))
    ensure(found.length === 1, 'Missing or duplicate ' + label)
    const c = found[0].cells
    return c[c.indexOf(label + ':') + 1]
  }
  const muni = field('District')
  ensure(
    muni.startsWith(district + ' ') &&
      field('Block') === block &&
      field('Lot') === lot &&
      field('Qual') === qual &&
      field('Class') === hit.cls,
    'Wrong property detail',
  )
  const street = field('Prop Loc')
  ensure(street === hit.street, 'Conflicting property locations')
  const address = site(street, muni.slice(5))
  const start = table.findIndex((r) => r.cells[0] === 'TAX-LIST-HISTORY')
  ensure(
    start > 0 &&
      table[start + 1]?.cells.slice(0, 5).join('|') ===
        'Year|Property Location|Land/Imp/Tot|Exemption|Assessed' &&
      !html.includes('More History'),
    'Expected expanded tax list',
  )
  const roll = table[start + 2]?.cells[0]
  ensure(
    /^20\d\d$/.test(roll) && table[start + 2].cells[1] === street,
    'Invalid current assessment',
  )
  return { address, field, street, table, start, roll: Number(roll) }
}

function assessments(record) {
  const { table, start, street, roll } = record
  const taxes = []
  const data = table
    .slice(start + 2)
    .map((r) => r.cells)
    .filter((c) => c.some(Boolean))
  ensure(data.length % 3 === 0, 'Truncated tax history')
  for (let i = 0; i < data.length; i += 3) {
    const [year, line, land, exempt, net] = data[i],
      building = data[i + 1][2],
      total = data[i + 2][2]
    ensure(
      line === street && Number(year) === roll - i / 3 && /^\d{4}$/.test(year),
      'Tax history property or year conflict',
    )
    ensure(
      [land, exempt, net, building, total].every((v) => /^\d{1,12}$/.test(v)) &&
        +land + +building === +total &&
        total - exempt === +net,
      'Assessment amounts disagree',
    )
    taxes.push({
      tax_year: +year,
      property_land_amount: +land,
      property_building_amount: +building,
      property_assessed_value_amount: +total,
      property_exemption_amount: +exempt,
      property_taxable_value_amount: +net,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    })
  }
  ensure(taxes.length, 'No assessment history')
  return taxes
}
function frame(html, id, cls) {
  const { district, block, lot, qual } = parts(id)
  const fields = { h00: block, h01: lot, h02: qual, i24: cls, ccdd: district }
  ensure(
    html.includes(
      "window.open('ch75.cgi?" +
        Object.entries(fields)
          .map(([k, v]) => k + '=' + v)
          .join('&') +
        "'",
    ) && html.includes('onclick=ch75_win()'),
    'Missing assessment postcard link',
  )
  return request('ch75', fields)
}
function pdf(html, id) {
  const { block, lot, qual } = parts(id)
  const path = html.match(
    /<frame name=FrmR src=\.\.\/(tmp\/ch75\.\d+\.pdf) resize>/i,
  )?.[1]
  ensure(
    path &&
      clean(html.match(/<title>(.*?)<\/title>/i)?.[1]) ===
        clean('Block:' + block + ' Lot:' + lot + ' ' + qual),
    'Unexpected notice frame',
  )
  return { method: 'GET', url: root + path }
}

function deeds(record, id) {
  const { district, block, lot, qual } = parts(id)
  const { field, table, start } = record
  const header = table.findIndex((r) => r.cells[0] === 'Sr1a')
  ensure(
    header > 0 &&
      header < start &&
      table[header].cells.slice(1, 5).join() === 'Date,Book,Page,Price',
    'Unexpected SR1A list',
  )
  const sales = []
  for (const row of table.slice(header + 1, start)) {
    const [more, when, book, page, price] = row.cells
    const key = row.href?.match(
      /^sr\.cgi\?&district=(\d+)&ms_user=&ssi=(\d+)&block=([^&]+)&lot=([^&]+)&qual=([^&]*)$/,
    )
    ensure(
      more === 'More Info' &&
        key &&
        key[1] === district &&
        key[3] === block &&
        key[4] === lot &&
        key[5] === qual,
      'Wrong SR1A link',
    )
    const name = 'sr' + key[2]
    ensure(
      !sales.some(
        (s) => s.name === name || (s.book === book && s.page === page),
      ),
      'Duplicate SR1A',
    )
    sales.push({
      name,
      when,
      book,
      page,
      price,
      req: request('sr', { district, ssi: key[2], block, lot, qual }),
    })
  }
  const when = field('Sale Date'),
    ref = field('Book').match(/^(\w*)\s*Page:\s*(\w*)$/),
    price = field('Price').match(/^(\d+)\s+NU#:/)?.[1]
  ensure(ref && price != null, 'Unclear sale summary')
  const [, book, page] = ref
  if (when === '00/00/00')
    ensure(!book && !page && price === '0', 'Partial summary sale')
  else {
    const found = sales.find((s) => s.book === book && s.page === page)
    if (found)
      ensure(
        found.when === when && found.price === price,
        'Conflicting summary and SR1A',
      )
    else sales.push({ when, book, page, price })
  }
  for (const s of sales)
    ensure(
      /^\d\d\/\d\d\/\d\d$/.test(s.when) &&
        /^\d{1,12}$/.test(s.price) &&
        s.book &&
        s.page &&
        !/^0+$/.test(s.book) &&
        !/^0+$/.test(s.page),
      'Invalid deed row',
    )
  return sales
}
function verifySale(html, id, record, s) {
  const { district, block, lot, qual } = parts(id)
  const r = rows(html).map((item) => item.cells)
  const after = (label) => {
    const i = r.findIndex((c) => c[0] === label)
    ensure(i >= 0 && r[i + 1], 'Missing SR1A ' + label)
    return r[i + 1]
  }
  const details = after('BOOK')
  const one = (label) => {
    const matches = r.filter((c) => c[0] === label && c[1] !== 'LOT')
    ensure(matches.length === 1, 'Unexpected SR1A key')
    return matches[0][1]
  }
  ensure(
    after('DATE')[1] === 'BURLINGTON' &&
      after('DATE')[2] === district + ' ' + record.address.municipality_name &&
      one('BLOCK') === block &&
      one('LOT') === lot &&
      one('QUAL') === qual &&
      after('PROPERTY LOCATION')[0] === record.street,
    'Wrong SR1A parcel or street',
  )
  ensure(
    details[0] === s.book &&
      details[1] === s.page &&
      details[2] === s.when &&
      details[5] === s.price,
    'Conflicting SR1A deed',
  )
  const year = after('YEAR SAME AS DEED')[0]
  ensure(
    /^(19|20)\d\d$/.test(year) && year.slice(2) === s.when.slice(-2),
    'Deed year conflict',
  )
  s.year = Number(year)
  const start = r.findIndex((c) => c[0] === 'ADDITIONAL BLOCKS/LOTS'),
    end = r.findIndex((c) => c[0] === 'NONUSABLE CODE')
  ensure(
    start > 0 &&
      end > start + 2 &&
      r[start + 1].join() === 'BLOCK,LOT,QUAL,LAND,BUILDINGS,TOTAL',
    'Incomplete SR1A allocation evidence',
  )
  s.multiple =
    r
      .slice(start + 2, end)
      .some(
        (c) =>
          c.length !== 6 ||
          c.slice(0, 3).some(Boolean) ||
          c.slice(3).some((v) => v !== '' && v !== '0'),
      ) ||
    /\b(?:LOTS?|BLOCKS?|PARCELS?|TRACTS?|MULTI(?:PLE)?|PORTFOLIO|PACKAGE|INCLUDES|ADDITIONAL|ASSEMBLAGE|BULK|COMBINED|PROPERTIES)\b/i.test(
      after('REMARKS:')[0],
    )
  s.reo = /^FIRST SALE AFTER FORECLOSURE\b/.test(after('REMARKS:')[0])
}

function cardFrame(html, id) {
  const { district, block, lot, qual } = parts(id)
  const data = { h00: block, h01: lot, h02: qual, ccdd: district }
  ensure(
    html.includes(
      "window.open('prc.cgi?" +
        Object.entries(data)
          .map(([k, v]) => k + '=' + v)
          .join('&') +
        "'",
    ) && html.includes('onclick=prc_win()'),
    'No property card link',
  )
  return request('prc', data)
}
function cardRequest(frame, id) {
  const { district, block, lot, qual } = parts(id)
  const file = frame.match(/href=\.\.\/(tmp\/prc-[a-zA-Z0-9.-]+\.pdf)>/i)?.[1]
  const prefix = 'tmp/prc-' + [district, block, lot, qual, ''].join('-')
  ensure(
    file?.startsWith(prefix) && /^\d+\.pdf$/.test(file.slice(prefix.length)),
    'Incorrect property card URL',
  )
  return { method: 'GET', url: root + file }
}

function date(y, m, d) {
  const value = y + '-' + m + '-' + d
  ensure(
    /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value &&
      !['1900-01-01', '1970-01-01'].includes(value),
    'Invalid or sentinel deed date',
  )
  return value
}

// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (
    (bytes[0] & 15) !== 8 ||
    bytes[0] > 120 ||
    bytes[1] & 32 ||
    (bytes[0] * 256 + bytes[1]) % 31
  )
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return (
      ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) &
      ((1 << n) - 1)
    )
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
    if (out.length >= 262144 || c === undefined)
      throw Error('Invalid or oversized statement page')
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
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n =
            k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++)
            lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51,
          59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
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
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

function readNotice(bytes, record, id, taxes) {
  const pdf = binary(bytes)
  ensure(
    pdf.startsWith('%PDF-') && /%%EOF\s*$/.test(pdf),
    'Truncated assessment notice',
  )
  // The printed form is a background. The data are a separate fixed-position Courier overlay.
  const overlays = []
  for (const stream of pdf.matchAll(
    /\/Filter\s*\[\s*\/FlateDecode\s*\]\s*\/Length (\d+) >> stream\r?\n/g,
  )) {
    const start = stream.index + stream[0].length
    const text = inflate(bytes.slice(start, start + Number(stream[1])))
    if (
      text.includes('DISTRICT:') &&
      text.includes('Burlington County Board of Taxation')
    )
      overlays.push(text)
  }
  ensure(overlays.length === 1, 'Expected one Burlington notice overlay')
  const line = (y) => {
    const matches = Array.from(
      overlays[0].matchAll(
        new RegExp(' 34 ' + y + ' Tm \\(([^()]*)\\) Tj', 'g'),
      ),
    )
    ensure(matches.length === 1, 'Missing or repeated notice field ' + y)
    return clean(matches[0][1])
  }
  const { block, lot, qual } = parts(id)
  ensure(
    line(638)
      .toUpperCase()
      .replace(/ TOWNSHIP$/, ' TWP')
      .replace(/ BOROUGH$/, ' BORO') ===
      'DISTRICT: ' + record.address.municipality_name &&
      line(584) === clean(block + ' ' + lot + ' ' + qual) &&
      line(566) === record.street + ' ' + record.field('Class'),
    'Wrong assessment postcard',
  )
  const [current, prior] = taxes
  ensure(
    prior &&
      line(602).split(' ')[0] === String(current.tax_year) &&
      line(512) === prior.tax_year + ' ' + prior.tax_year,
    'Notice year conflict',
  )
  ensure(
    line(539).replace(/,/g, '') ===
      [
        current.property_land_amount,
        current.property_building_amount,
        current.property_assessed_value_amount,
      ].join(' ') &&
      line(503).replace(/,/g, '') ===
        String(prior.property_assessed_value_amount),
    'Notice total conflict',
  )
  const amount = line(494).replace(/,/g, '')
  ensure(/^\$\d+\.\d{2}$/.test(amount), 'Unsupported prior tax')
  prior.yearly_tax_amount = Number(amount.slice(1))
}

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  function check(name, expected) {
    const req = caps.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString || {},
      wanted = expected.multiValueQueryString || {}
    ensure(
      req?.url === expected.url &&
        req.method === 'GET' &&
        Object.keys(q).length === Object.keys(wanted).length &&
        Object.keys(wanted).every(
          (k) => JSON.stringify(q[k]) === JSON.stringify(wanted[k]),
        ),
      'Wrong source request ' + name,
    )
  }
  async function emit(type, value, sources, key = type) {
    await writeJson(key, value)
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + source,
      )
    if (!['property', 'deed'].includes(type))
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }

  const q = caps.find((c) => c.name === 'search')?.request.multiValueQueryString
  const id = ['district', 'block', 'lot', 'qual']
    .map((k) => q?.[k]?.[0])
    .filter(Boolean)
    .join('_')
  check('search', search(id))
  const hit = result(await readCapture('search'), id)
  check('detail', hit.detail)
  const html = await readCapture('detail')
  const record = readBoard(html, id, hit)
  const { field, address, roll } = record
  const cls = hit.cls,
    built = Number(field('Year Built')),
    coords = {}
  ensure(
    !field('Year Built') || (Number.isInteger(built) && built <= roll),
    'Invalid build year',
  )
  const origin = ['search', 'detail'],
    names = [...origin]

  // MicroSystems property card. Only read the text stream on single-page cards.
  function readCard(bytes, record, id) {
    const body = binary(bytes)
    const start = body.indexOf('%PDF-')
    ensure(
      start === 0 ||
        (start > 0 && /^HTTP\/1\.1 200 OK\r\n/.test(body) && start < 256),
      'Invalid property card',
    )
    const pdf = body.slice(start)
    ensure(
      /%%EOF\s*$/.test(pdf) &&
        (pdf.match(/\/Type\s*\/Page\b/g) || []).length === 1,
      'Expected a complete single-page card',
    )
    const stream = pdf.match(
      /5 0 obj\s*<<\/Length 6 0 R\/Filter \/FlateDecode>>\s*stream\r?\n/,
    )
    const size = Number(pdf.match(/6 0 obj\s+(\d+)\s+endobj/)?.[1])
    ensure(
      stream && size > 0 && /\/Contents\s*5 0 R/.test(pdf),
      'Unrecognized card content',
    )
    const pos = start + stream.index + stream[0].length
    const page = inflate(bytes.slice(pos, pos + size))
    const data = page.match(
      /\/R\d+ [\d.]+ Tf\s+0 0\.96 -1 -0 21\.6 68\.4 Tm([\s\S]*?)ET/,
    )?.[1]
    ensure(data, 'No card text')
    const lines = []
    for (const l of data.split('\n')) {
      if (!/T[Jj]|\)'$/.test(l)) continue
      const pieces = Array.from(
        l.matchAll(/\(((?:\\.|[^()])*)\)|-\d{3,}(?:\.\d+)?/g),
        (m) => (m[1] === undefined ? ' ' : m[1].replace(/\\([()])/g, '$1')),
      )
      lines.push(clean(pieces.join('')))
    }
    const { block, lot, qual } = parts(id)
    const { field, street, roll } = record
    ensure(
      lines[0] === block &&
        lines[1] === lot &&
        (!qual || lines[2] === qual) &&
        lines.some((l) => l.endsWith(' ' + field('Class') + ' ' + street)),
      'Conflicting card parcel or street',
    )
    function value(key) {
      const matches = lines.filter((l) => l.startsWith(key + ' '))
      ensure(matches.length <= 1, 'Repeated card field ' + key)
      return matches[0]?.slice(key.length + 1) || ''
    }
    const area = value('Livable Area:'),
      year = value('Year Built:')
    ensure(
      /^\d+$/.test(area) &&
        area === field('Square Ft') &&
        year === field('Year Built'),
      'Card area or year conflict',
    )
    const transfers = []
    const when = value('SALE DATE'),
      price = value('SALE PRICE')
    if (when && when !== '00/00/00') {
      ensure(
        /^\d\d\/\d\d\/\d\d$/.test(when) && /^\d{1,12}$/.test(price),
        'Bad card sale',
      )
      const [mm, dd, yy] = when.split('/')
      const entry = {
        ownership_transfer_date: date(
          roll - ((roll - Number(yy)) % 100),
          mm,
          dd,
        ),
      }
      if (!field('Addl Lots') && Number(price) > 1)
        entry.purchase_price_amount = Number(price)
      transfers.push(entry)
    } else ensure(!Number(price), 'Undated card price')
    return {
      transfers,
      lines,
      value,
      area: Number(area),
      oneFamily: value('Type and Use:') === 'ONE FAMILY',
    }
  }

  const sales = deeds(record, id)
  for (const s of sales) {
    if (s.req) {
      check(s.name, s.req)
      names.push(s.name)
      verifySale(await readCapture(s.name), id, record, s)
    }
    const [mm, dd, yy] = s.when.split('/')
    // For an older summary with no SR1A, resolve MM/DD/YY within the hundred years ending at the roll.
    const year = s.year ?? roll - ((roll - Number(yy)) % 100)
    ensure(year <= roll, 'Future deed')
    s.value = { ownership_transfer_date: date(year, mm, dd) }
    if (s.reo) s.value.sale_type = 'ReoPostForeclosureSale'
    if (+s.price > 1 && !field('Addl Lots') && !s.multiple)
      s.value.purchase_price_amount = +s.price
  }
  sales.sort((a, b) =>
    b.value.ownership_transfer_date.localeCompare(
      a.value.ownership_transfer_date,
    ),
  )

  check('display', cardFrame(html, id))
  check('card', cardRequest(await readCapture('display'), id))
  names.push('display', 'card')
  const info = readCard(readCaptureBytes('card'), record, id)

  // A separate card may report an older sale, without a deed reference.
  for (const entry of info.transfers) {
    const same = sales.find(
      (s) => s.value.ownership_transfer_date === entry.ownership_transfer_date,
    )
    if (same) {
      ensure(
        same.value.purchase_price_amount == null ||
          entry.purchase_price_amount == null ||
          same.value.purchase_price_amount === entry.purchase_price_amount,
        'Card sale price conflict',
      )
      same.card = true
    } else sales.push({ value: entry, card: true })
  }
  sales.sort((a, b) =>
    b.value.ownership_transfer_date.localeCompare(
      a.value.ownership_transfer_date,
    ),
  )

  const taxes = assessments(record)
  check('frame', frame(html, id, cls))
  check('notice', pdf(await readCapture('frame'), id))
  names.push('frame', 'notice')
  readNotice(readCaptureBytes('notice'), record, id, taxes)

  ensure(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (x) => x == null || x === id,
    ),
    'Conflicting parcel input',
  )
  ensure(
    caps.length === names.length &&
      names.every((n) => caps.some((c) => c.name === n)),
    'Missing or duplicate evidence',
  )
  for (const c of caps) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (cls === '2') property.property_usage_type = 'Residential'
  if (cls === '1') property.build_status = 'VacantLand'
  if (cls === '4A') property.property_usage_type = 'Commercial'
  if (cls === '4B') property.property_usage_type = 'Industrial'
  if (built) {
    ensure(
      Number.isInteger(built) && built >= 1600 && built <= 2099,
      'Invalid construction year',
    )
    property.property_structure_built_year = built
    if (cls === '2') property.build_status = 'Improved'
  }
  const location = {
    township: null,
    range: null,
    section: null,
    block: parts(id).block,
    lot: parts(id).lot,
    ...coords,
  }

  if (field('Zone')) property.zoning = field('Zone')
  if (field('Style') === 'TH' && cls === '2')
    property.structure_form = 'TownhouseRowhouse'
  if (info.oneFamily) {
    property.number_of_units = 1
    origin.push('card')
  }
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Burlington parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  const cardSources = ['display', 'card']
  await emit(
    'file',
    {
      name: 'Burlington property card ' + id,
      original_url: caps.find((c) => c.name === 'card').request.url,
    },
    cardSources,
    'file_card',
  )

  // The Grantee column is a sale participant field. Grantor and mailing cells are excluded.
  async function grantees(s, key) {
    if (!s.req) return
    const row = record.table.find((row) =>
      row.href?.includes('&ssi=' + s.name.slice(2) + '&'),
    )
    const header = record.table.find((row) => row.cells[0] === 'Sr1a')
    ensure(
      header?.cells[7] === 'Grantee' && row?.cells.length === 8,
      'Unclear grantee column',
    )
    const raw = row.cells[7]
    if (
      !raw ||
      /\b(?:UNKNOWN|REDACTED|NONE|TRUST|ESTATE|ET AL|EXEMPT|CUSTODIAN|TRUSTEE)\b/.test(
        raw,
      )
    )
      return
    const report = rows(await readCapture(s.name)).find(
      (r) => r.cells[2] === 'G R A N T E E',
    )
    ensure(
      report && (report.cells[3] + ' ').startsWith(raw + ' '),
      'Conflicting grantee',
    )
    const parties = []
    if (/^[A-Z0-9 .'-]+ (?:INC|LLC|LP|CORP|LTD)\.?$/.test(raw))
      parties.push({ name: raw, sunbiz_document_number: null })
    else {
      const title = (v) =>
        v.toLowerCase().replace(/(^|[-'])[a-z]/g, (t) => t.toUpperCase())
      const people = raw
        .split(/\s*&\s*/)
        .map((v) =>
          v.match(/^([A-Z]{2,}(?:[-'][A-Z]+)*),\s*([A-Z]{2,}(?:[-'][A-Z]+)*)$/),
        )
      if (!people.every(Boolean)) return
      for (const [, last, first] of people)
        parties.push({
          first_name: title(first),
          last_name: title(last),
          middle_name: null,
          birth_date: null,
          suffix_name: null,
          prefix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        })
    }
    for (const [i, party] of parties.entries()) {
      const type = party.name ? 'company' : 'person',
        code = type + '_' + s.name + '_' + (i + 1)
      await writeJson(code, party)
      for (const name of ['detail', s.name])
        await link(
          type + '_has_source_http_request',
          code,
          'source_http_request_' + name,
        )
      await link('sales_history_has_' + type, key, code)
    }
  }

  const { value, lines } = info
  const structure = {
    architectural_style_type: null,
    attachment_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
  }
  const style = value('Style:')
  if (
    ['COLONIAL', 'RANCH', 'CONTEMPORARY', 'VICTORIAN', 'TUDOR'].includes(style)
  )
    structure.architectural_style_type = style[0] + style.slice(1).toLowerCase()
  const stories = {
    'ONE STORY': 1,
    'TWO STORY': 2,
    'THREE STORY': 3,
    '1 STORY': 1,
    '2 STORY': 2,
    '3 STORY': 3,
  }[value('Story Height:')]
  if (stories) structure.number_of_stories = stories
  structure.exterior_wall_material_primary =
    {
      'VINYL SIDING': 'Vinyl Siding',
      BRICK: 'Brick',
      'WOOD SIDING': 'Wood Siding',
      STUCCO: 'Stucco',
    }[value('Exterior Fin:')] || null
  if (
    lines[lines.findIndex((l) => l.startsWith('Exterior Fin:')) + 1] === 'BRICK'
  )
    structure.exterior_wall_material_secondary = 'Brick Accent'
  structure.roof_design_type =
    { GABLE: 'Gable', HIP: 'Hip', FLAT: 'Flat', MANSARD: 'Mansard' }[
      value('Roof Type:')
    ] || null
  if (value('Roof Material:') === 'ASPH SHINGLE')
    structure.roof_material_type = 'Shingle'
  structure.foundation_material =
    {
      'CONCRETE BLOCK': 'Concrete Block',
      'POURED CONCRETE': 'Poured Concrete',
    }[value('Foundation:')] || null
  const finished = value('BASEMENT FIN').match(/^(\d+) SF$/)
  if (finished) structure.finished_basement_area = Number(finished[1])
  const basement = lines.find((l) => /^BASEMENT \d+ SF$/.test(l))
  if (finished && basement) {
    const area = Number(basement.split(' ')[1])
    ensure(area >= Number(finished[1]), 'Finished area exceeds basement')
    structure.unfinished_basement_area = area - Number(finished[1])
  }
  if (Object.values(structure).some((x) => x != null))
    await emit('structure', structure, ['card'])
  const utility = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  if (lines.some((l) => /^HEAT PUMP \d+ SF$/.test(l))) {
    utility.heating_system_type = 'HeatPump'
    utility.hvac_equipment_component = 'HeatPump'
  } else if (lines.some((l) => /^FORCED HOT AIR \d+ SF$/.test(l)))
    utility.heating_system_type = 'Central'
  if (lines.some((l) => /^(?:CENTRAL AIR|AC ADDED TO HOT) \d+ SF$/.test(l)))
    utility.cooling_system_type = 'CentralAir'
  if (Object.values(utility).some((x) => x != null))
    await emit('utility', utility, ['card'])
  const spaces = {}
  async function room(type, fields = {}) {
    const i = (spaces[type] = (spaces[type] || 0) + 1)
    const item = {
      ...{
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      },
      space_type: type,
      space_type_index: String(i),
      is_finished: true,
      is_exterior: false,
      ...fields,
    }
    await emit(
      'layout',
      item,
      ['card'],
      'layout_' + type.toLowerCase().replace(/ /g, '_') + '_' + i,
    )
  }
  if (info.area > 0)
    await room('Building', {
      livable_area_sq_ft: info.area,
      built_year: built || null,
    })
  const rooms = value('Room Count:').match(/\bBed:\s*(\d+)\b/)
  if (rooms) {
    ensure(+rooms[1] <= 50, 'Invalid bedroom count')
    for (let i = 0; i < Number(rooms[1]); i++) await room('Bedroom')
  }
  if (
    /^(?:Mod:|Avg:|Old:)/.test(value('Kitchen:')) &&
    /\b(?:Mod|Avg|Old):\s*1\b/.test(value('Kitchen:'))
  )
    await room('Kitchen')
  if (finished) await room('Basement', { size_square_feet: +finished[1] })

  const acres = Number(field('Acreage')),
    dimensions = field('Land Desc')
  await emit('parcel', { parcel_identifier: id }, origin)
  const size = dimensions?.match(/^([1-9]\d{0,4})X([1-9]\d{0,4})$/i)
  const area = size ? +size[1] * +size[2] : null
  const landAcres = acres || area / 43560
  if (landAcres) {
    if (area && acres)
      ensure(Math.abs(area / 43560 - acres) <= 0.0001, 'Lot area conflict')
    ensure(Number.isFinite(landAcres) && landAcres > 0, 'Invalid acreage')
    await emit(
      'lot',
      {
        lot_size_acre: landAcres,
        lot_area_sqft: area,
        lot_type:
          landAcres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: size ? +size[1] : null,
        lot_width_feet: size ? +size[2] : null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      origin,
    )
  }

  await emit(
    'file',
    {
      name: 'Burlington assessment postcard ' + roll,
      original_url: caps.find((c) => c.name === 'notice').request.url,
    },
    ['frame', 'notice'],
    'file_notice',
  )
  for (const t of taxes) {
    const key = 'tax_' + t.tax_year,
      notice = t.tax_year >= roll - 1
    await emit('tax', t, notice ? ['detail', 'notice'] : ['detail'], key)
  }

  for (const [i, s] of sales.entries()) {
    const key = i ? 'sales_history_' + (i + 1) : 'sales_history'
    const sources = s.req ? ['detail', s.name] : ['detail']
    if (s.card) sources.push('card')
    await emit('sales_history', s.value, sources, key)
    await grantees(s, key)
    if (!s.book) continue
    const ref = 'deed_' + (i + 1)
    await emit('deed', { book: s.book, page: s.page }, sources, ref)
    await link('sales_history_has_deed', key, ref)
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
