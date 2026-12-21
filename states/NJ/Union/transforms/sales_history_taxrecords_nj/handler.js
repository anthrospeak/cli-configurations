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
    after('DATE')[1] === 'UNION' &&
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
    // A summary with no additional lots can still contain a combined
    // amount. Require the linked SR1A allocation table and its remarks.
    if (s.req && +s.price > 1 && !field('Addl Lots') && !s.multiple)
      s.value.purchase_price_amount = +s.price
  }
  sales.sort((a, b) =>
    b.value.ownership_transfer_date.localeCompare(
      a.value.ownership_transfer_date,
    ),
  )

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

  ensure(sales.length, 'No deed reported')
  for (const [i, s] of sales.entries()) {
    const key = i ? 'sales_history_' + (i + 1) : 'sales_history'
    const sources = s.req ? ['detail', s.name] : ['detail']

    if (!i) {
      await emit('sales_history', s.value, sources, key)
      await link('sales_history_has_file', key, 'file')
    } else {
      // The Sales History group permits one primary edge. Retain each earlier transfer via its sources.
      await writeJson(key, s.value)
      for (const src of sources)
        await link(
          'sales_history_has_source_http_request',
          key,
          'source_http_request_' + src,
        )
    }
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
  const other = new Set(["frame","notice"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
