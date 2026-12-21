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

async function acquireParcel({ input, params, tools }) {
  ensure(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  const id = input.parcel_id
  parts(id)
  async function get(name, request) {
    const r = await tools.http.request(request)
    ensure(r.status === 200, name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }

  const hit = result((await get('search', search(id))).text(), id)
  const html = (await get('detail', hit.detail)).text()
  const record = readBoard(html, id, hit)

  const sales = deeds(record, id)
  for (const s of sales)
    if (s.req) verifySale((await get(s.name, s.req)).text(), id, record, s)

  const display = await get('display', cardFrame(html, id))
  const card = await get('card', cardRequest(display.text(), id))
  ensure(
    card.body.slice(0, 256).toString().includes('%PDF-'),
    'Missing property card PDF',
  )

  assessments(record)
  const page = (await get('frame', frame(html, id, hit.cls))).text()
  const notice = await get('notice', pdf(page, id))
  ensure(
    String.fromCharCode(...notice.body.slice(0, 5)) === '%PDF-',
    'Expected an assessment postcard',
  )
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
