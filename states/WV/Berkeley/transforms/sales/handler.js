import { load } from 'cheerio'
const reportUrl = 'https://mapwv.gov/Assessment/Detail/'
function check(ok, code) {
  if (!ok) throw new EvidenceError(code)
}
class EvidenceError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
// CLI 2.11 canonicalizes the request path without its trailing slash.
function pid(request) {
  const q = request?.multiValueQueryString,
    id = q?.PID?.[0]
  check(
    request?.method === 'GET' &&
      request.url === reportUrl.slice(0, -1) &&
      Object.keys(request).length === 3 &&
      Array.isArray(q?.PID) &&
      q.PID.length === 1 &&
      Object.keys(q).length === 1 &&
      typeof id === 'string' &&
      /^02\d{2}[0-9A-Z]{4}\d{8}0000$/.test(id),
    'INVALID_REQUEST',
  )
  return id
}
function address(line) {
  const unit =
    / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = {
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    CIRCLE: 'Cir',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    CROSSING: 'Xing',
    SQUARE: 'Sq',
    POINT: 'Pt',
    TRACE: 'Trce',
    RIDGE: 'Rdg',
    PIKE: 'Pike',
    WAY: 'Way',
    RUN: 'Run',
    LOOP: 'Loop',
    WALK: 'Walk',
    PATH: 'Path',
    PASS: 'Pass',
    MEWS: 'Mews',
  }
  const end = words.pop()
  const type =
    types[end] || Object.values(types).find((v) => v.toUpperCase() === end)
  const street = words.join(' ')
  const invalid =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !invalid.test(street) &&
      !words.some((w) => dir.test(w)) &&
      (!unit || (!invalid.test(unit[1]) && !/^0+$/.test(unit[1]))),
    'INVALID_SITUS',
  )
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'WV',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Berkeley',
    country_code: 'US',
  }
}
// Select only the report fields below. The HTML also includes historical owners
// and mailing addresses, which must never be used for site or party facts.
function read(html, id) {
  const $ = load(html)
  const text = (e) => $(e).text().trim().replace(/\s+/g, ' ')
  const labels = (name) =>
    $('td')
      .toArray()
      .filter((e) => !$(e).find('table').length && text(e) === name)
      .map((e) => $(e).next('td')[0])
  function field(name) {
    const cells = labels(name)
    check(
      cells.length === 1 && cells[0],
      {
        'Root PID': 'MISSING_ROOT',
        'Land Use': 'MISSING_USE',
        'Physical Address': 'MISSING_SITE',
        '# of Buildings (Cards)': 'MISSING_COUNT',
      }[name] || 'INVALID_REPORT_FIELD',
    )
    return cells[0]
  }
  function table(header) {
    const tables = $('table')
      .toArray()
      .filter(
        (e) =>
          $(e).children('thead').find('th').toArray().map(text).join('|') ===
          header,
      )
    check(tables.length <= 1, 'DUPLICATE_TABLE')
    if (!tables.length)
      check(
        !$('thead')
          .toArray()
          .some(
            (h) =>
              text($(h).find('th')[0]) === header.split('|')[0] &&
              header.split('|')[0] !== 'Card',
          ),
        'UNEXPECTED_COLUMNS',
      )
    if (!tables.length) return []
    return $(tables[0])
      .children('tbody')
      .children('tr')
      .toArray()
      .map((e) => {
        const cells = $(e).children('td').toArray()
        check(cells.length === header.split('|').length, 'INVALID_ROW_WIDTH')
        return cells
      })
  }
  const root = field('Root PID'),
    gis = [
      id.slice(0, 2),
      id.slice(2, 4),
      id.slice(4, 8),
      id.slice(8, 12),
      id.slice(12, 16),
    ].join('-')
  check(
    text(root) === id &&
      labels('Parcel ID').map(text).join('|') === gis + '|' + gis &&
      labels('County').map(text).join('|') === 'Berkeley|2 - Berkeley',
    'PARCEL_CONFLICT',
  )
  const info = table(
    'Tax Class|Book / Page|Deeded Acres|Calculated Acres|Legal Description',
  )
  check(info.length === 1, 'INVALID_GENERAL_INFORMATION')
  const legal = text(info[0][4]).toUpperCase()
  // One explicit lot or block in the current legal description. No artificial
  // coordinates, no use of the tax district as a survey township.
  function component(label) {
    const hits = [
      ...legal.matchAll(
        new RegExp(
          '\\b(?:' + label + ')\\.? +([0-9]+[A-Z]?|[A-Z])(?= |$)',
          'g',
        ),
      ),
    ]
    if (
      hits.length !== 1 ||
      /^(?:AND |& |TO |THRU |[-+])/.test(
        legal.slice(hits[0].index + hits[0][0].length).trim(),
      )
    )
      return null
    return hits[0][1]
  }
  const location = {
    township: null,
    range: null,
    section: null,
    lot:
      component('LOT|LT') ||
      /^LOTS +([0-9]+-[0-9]+)(?= |$)/.exec(legal)?.[1] ||
      null,
    block: component('BLOCK|BLK'),
  }
  check(location.lot || location.block, 'NO_VERIFIED_LOCATION')
  const physical = field('Physical Address'),
    line = text(physical).toUpperCase()
  const site = address(line)
  const addresses = table('Address|City|State|Zip|Unit|Alternate Unit')
  const exact = addresses.filter((r) => text(r[0]).toUpperCase() === line)
  check(exact.length <= 1, 'AMBIGUOUS_SITE')
  const local = exact[0]
  if (local) {
    const [, city, state, zip, unit, alt] = local.map(text)
    check(
      state === 'WV' &&
        (!unit || unit === site.unit_identifier) &&
        (!alt || alt === 'No Unit' || alt === site.unit_identifier),
      'SITE_CONFLICT',
    )
    if (/^254\d\d$/.test(zip)) site.postal_code = zip
    // E-911 frequently reports abbreviated codes such as MART.
    if (
      /^[A-Z][A-Z '-]{4,}$/.test(city) &&
      !/^(?:UNKNOWN|UNASSIGNED|NO CITY)$/.test(city)
    )
      site.city_name = city
  }
  if (!addresses.length) {
    const inline = field('E-911 Address'),
      full = text(inline).toUpperCase()
    if (full.startsWith(line + ' ')) {
      const match = /^([A-Z][A-Z '-]*) WV (254\d{2})$/.exec(
        full.slice(line.length + 1),
      )
      if (match && /^[A-Z]{2,}$/.test(match[1])) {
        site.postal_code = match[2]
        // The inline locality is not a separately labeled city.
      }
    }
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(info[0][4]),
  }
  const traces = []
  function trace(e, entity, field) {
    const path = []
    for (
      let node = e;
      node?.type === 'tag' && node.name !== 'body';
      node = node.parent
    )
      path.unshift(
        node.name +
          ':nth-of-type(' +
          ($(node).prevAll(node.name).length + 1) +
          ')',
      )
    check(
      $(path.join(' > ')).length === 1 && $(path.join(' > '))[0] === e,
      'UNRESOLVED_CELL',
    )
    traces.push([path.join(' > '), { entity, field }])
  }
  trace(root, 'property', 'parcel_identifier')
  trace(info[0][4], 'property', 'property_legal_description_text')
  for (const k of ['lot', 'block'])
    if (location[k]) trace(info[0][4], 'location', k)
  for (const k of [
    'street_number',
    'street_name',
    'street_pre_directional_text',
    'street_suffix_type',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[k]) trace(physical, 'normalized_address', k)
  if (site.postal_code)
    trace(
      local?.[3] || field('E-911 Address'),
      'normalized_address',
      'postal_code',
    )
  if (site.city_name) trace(local[1], 'normalized_address', 'city_name')
  return {
    text,
    field,
    table,
    root,
    info: info[0],
    property,
    location,
    site,
    traces,
    trace,
  }
}
function transfer(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  check(m, 'INVALID_SALE_DATE')
  const date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  check(
    Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date &&
      date > '1800-01-01' &&
      date <= new Date().toISOString().slice(0, 10) &&
      !['1900-01-01', '1970-01-01', '1899-12-30'].includes(date),
    'INVALID_SALE_DATE',
  )
  return date
}
function checkProvenance(input, archive, c, id) {
  const a = archive.assembly,
    s = a?.sources?.[0],
    p = c.provenance
  check(
    input.parcel?.parcel_identifier === id &&
      a?.dataset === 'events' &&
      a.assembler === 'by_sale' &&
      a.record_key === archive.request_identifier &&
      a.sources?.length === 1 &&
      s.source_id === 'mapwv' &&
      s.key === id &&
      /^[a-f0-9]{64}$/.test(s.sha256) &&
      p?.source_id === 'mapwv' &&
      p.original_name === 'report' &&
      p.input_key === id &&
      p.input_sha256 === s.sha256 &&
      pid(p.original_request) === id,
    'INVALID_PROVENANCE',
  )
}
function records({ table, text, trace }, archive, id) {
  const rows = table(
    'Sale Date|Price|Sale Type|Source Code|Validity Code|Book|Page',
  )
  if (!rows.length && archive.request_identifier === id) return []
  const dates = rows.map((r) => transfer(text(r[0])))
  check(new Set(dates).size === rows.length, 'AMBIGUOUS_SALE_DATE')
  const i = dates.findIndex(
    (date) => archive.request_identifier === id + '_' + date,
  )
  check(i >= 0, 'SALE_KEY_CONFLICT')
  // The report does not establish parcel-level allocation or MISMO sale type.
  trace(rows[i][0], 'sales_history', 'ownership_transfer_date')
  return [
    { type: 'sales_history', value: { ownership_transfer_date: dates[i] } },
  ]
}
export async function handler(ctx) {
  const archive = ctx.input.captures,
    c = archive?.captures?.[0]
  if (
    archive?.captures?.length !== 1 ||
    c?.name !== 'report' ||
    c.type !== 'html' ||
    c.path !== 'captures/report.html'
  )
    return ctx.reject('INVALID_CAPTURE_SET')
  if (!ctx.input.capture_documents?.report)
    return ctx.block('EMBED_CAPTURES_REQUIRED')
  let id, data, items
  try {
    id = pid(c.request)
    checkProvenance(ctx.input, archive, c, id)
    data = read(ctx.readCaptureBytes('report').toString(), id)
    items = records(data, archive, id)
  } catch (e) {
    if (e instanceof EvidenceError) return ctx.reject(e.code)
    throw e
  }
  if (!items.length) return ctx.skip('NO_HISTORY_ROWS')
  for (const [selector, target] of data.traces)
    ctx.map('report', selector, target)
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to })
  const emit = async (type, value, name = type) => {
    await ctx.writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await ctx.writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents.report,
  )
  await emit('property', data.property)
  await emit('normalized_address', data.site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', data.location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'WV Real Estate Assessment Data',
    original_url: reportUrl + '?PID=' + id,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  for (const { type, value, name = type } of items) {
    await emit(type, value, name)
    await link('property_has_' + type, 'property', name)
    if (type === 'tax' || type === 'sales_history')
      await link(type + '_has_file', name, 'file')
  }
}
