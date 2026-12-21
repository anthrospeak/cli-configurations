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
      id.trim() === id &&
      /^20(?:0[1-9]|1\d|2[01])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Union PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  ensure(!/\d\.\d/.test(line), 'Ambiguous decimal in location')
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(
    /^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+([A-Z0-9].+)$/,
  )
  ensure(
    match &&
      !/\b(?:UNKNOWN|WITHHELD|NOT AVAILABLE|NO LOCATION|PLACEHOLDER|UNSPECIFIED|UNLISTED|UNLOCATED|UNK|TBD|NOT PROVIDED|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
    LA: 'Ln',
    SQ: 'Sq',
    SQUARE: 'Sq',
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
    HIGHWAY: 'Hwy',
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
      !/^(?:UNKNOWN|UNK|WITHHELD|REDACTED|NULL|TBD|NA|NONE|0+|-+)$/.test(
        unit?.[1] || '',
      ),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NULL|TBD|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Union',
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

// Union County Board of Taxation public assessment search. The qualifier is part of the key.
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
  for (const [key, value] of Object.entries(parts(id))) {
    const echoed = [
      ...html.matchAll(
        new RegExp('<input type=hidden name=' + key + " value='([^']*)'", 'gi'),
      ),
    ]
    ensure(
      echoed.length === 1 && echoed[0][1] === value,
      'Conflicting Board search key',
    )
  }
  const hits = rows(html).filter((r) => r.href)
  ensure(
    hits.length === 1 &&
      html.includes('>1 Records Found for District: ' + district + ' '),
    'No unique Union parcel',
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
  ensure(
    html.includes('ms_user=ctb20') &&
      html.includes('district=' + district + '&ms_user=ctb20'),
    'Not a Union Board detail',
  )
  ensure(
    !html.includes('onclick=prc_win()'),
    'Unprocessed additional property card',
  )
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
      text.includes('Union County Board of Taxation')
    )
      overlays.push(text)
  }
  ensure(overlays.length === 1, 'Expected one Union notice overlay')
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
  const req = search(id)
  const target =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v))
      .join('&')
  ensure(input.captures.sourceUrl === target, 'Wrong search URL')
  const hit = result(await readCapture('search'), id)
  check('detail', hit.detail)
  const html = await readCapture('detail')
  const record = readBoard(html, id, hit)
  const { field, address, roll } = record
  const searchPage = await readCapture('search')
  ensure(
    clean(searchPage).includes(
      '1 Records Found for District: ' + field('District') + ' Data as of ',
    ),
    'Conflicting district',
  )

  const cls = hit.cls,
    built = Number(field('Year Built')),
    coords = {}
  ensure(
    !field('Year Built') || (Number.isInteger(built) && built <= roll),
    'Invalid build year',
  )
  const origin = ['search', 'detail'],
    names = [...origin]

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

  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Union parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit(
    'file',
    {
      name: 'Union assessment postcard ' + roll,
      original_url: caps.find((c) => c.name === 'notice').request.url,
    },
    ['frame', 'notice'],
    'file_notice',
  )
  for (const t of taxes) {
    const key = 'tax_' + t.tax_year,
      notice = t.tax_year >= roll - 1
    await emit('tax', t, notice ? ['detail', 'notice'] : ['detail'], key)
    await link('tax_has_file', key, 'file')
    if (notice) await link('tax_has_file', key, 'file_notice')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["sr#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
