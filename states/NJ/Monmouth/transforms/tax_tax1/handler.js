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
      /^13(?:0[1-9]|[1-4][0-9]|5[0-3])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Monmouth PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|N A|NA|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|UNK|REDACTED|0+)$/.test(unit?.[1] || ''),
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
    county_name: 'Monmouth',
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

// Monmouth County Board of Taxation public assessment search. The qualifier is part of the key.
const root = 'https://tax1.co.monmouth.nj.us/'
function request(path, fields) {
  return {
    url: root + 'cgi-bin/' + path + '.cgi',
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
    'No unique Monmouth parcel',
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
    .filter(
      (c) =>
        c.some(Boolean) &&
        c[0] !== '*Click on Underlined Year for Tax List Page',
    )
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
  const expected = search(id)
  check('search', expected)
  const queryString = Object.entries(expected.multiValueQueryString)
    .map(([k, [v]]) => k + '=' + encodeURIComponent(v))
    .join('&')
  ensure(
    input.captures.sourceUrl === expected.url + '?' + queryString,
    'Conflicting Board source URL',
  )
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

  const taxes = assessments(record)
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
      name: 'Monmouth parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  for (const t of taxes) {
    const key = 'tax_' + t.tax_year
    await emit('tax', t, ['detail'], key)
    await link('tax_has_file', key, 'file')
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
  const other = new Set(["card","display","sr#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
