// Wisconsin State Cartographer's Office / DOA-WLIP V12 via Esri ArcGIS.
// https://www.sco.wisc.edu/parcels/data/ • https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0/query'
const fields =
  'CONAME,PARCELFIPS,STATE,STATEID,PARCELID,SITEADRESS,SITEADRESS_STAND,ADDNUMPREFIX,ADDNUM,ADDNUMSUFFIX,PREFIX,STREETNAME,STREETTYPE,SUFFIX,UNITTYPE,UNITID,PLACENAME,ZIPCODE,ZIP4,LONGITUDE,LATITUDE,DEEDACRES,PROPCLASS,TAXROLLYEAR,LNDVALUE,IMPVALUE,CNTASSDVALUE,ESTFMKVALUE,NETPRPTA,GRSPRPTA'
const valid = (id) => typeof id === 'string' && /^\d{10}$/.test(id) && id !== '0000000000'
function query(id) {
  return {
    where: ["CONAME='MILWAUKEE' AND PARCELID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const a = data.features[0]?.attributes
  if (
    a?.PARCELID !== id ||
    a.STATEID !== '079' + id ||
    a.STATE !== 'WI' ||
    a.CONAME !== 'MILWAUKEE' ||
    a.PARCELFIPS !== '079' ||
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
  )
    return null
  return a
}

// City of Milwaukee WebPro. Exact tax key search, then its one public card.
// Do not request summary, mailing or owner details.
const cityBase = 'https://assessments.milwaukee.gov/'
const pages = { search: 'SearchResults', values: 'g_previous', sales: 'g_sales' }
function webRequest(name, key) {
  return {
    method: 'GET',
    url: cityBase + pages[name] + '.asp',
    multiValueQueryString:
      name === 'search' ? { SearchParcel: [key] } : { AccountNumber: [key], Card: ['1'] },
  }
}
function account($, id) {
  const rows = $('#T1 tbody tr')
  const a = rows.find('td:first-child a')
  const m = /^Summary\.asp\?AccountNumber=(\d+)&Card=1$/.exec(a.attr('href') || '')
  if (
    rows.length !== 1 ||
    a.length !== 1 ||
    a.text().trim() !== id ||
    !m ||
    rows.find('td').length !== 10 ||
    $('#T1 th').first().text().trim() !== 'Taxkey' ||
    $('#T1 th').eq(1).text().trim() !== 'Location'
  )
    return null
  return m[1]
}
function historyPage($, name, key) {
  const title = name === 'sales' ? 'Sales history' : 'Previous assessments'
  const links = $('a[href]')
    .toArray()
    .map((el) => $(el).attr('href'))
    .filter((s) => /^summary\.asp\?/i.test(s))
  return (
    $('h1').text().trim() === title &&
    links.length === 1 &&
    links[0].toLowerCase() === 'summary.asp?accountnumber=' + key + '&card=1'
  )
}

function matches(r, expected) {
  const q = r?.multiValueQueryString,
    e = expected.multiValueQueryString
  return (
    r?.method === 'GET' &&
    r.url === expected.url &&
    Object.keys(r).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(e).length &&
    Object.entries(e).every(([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v)
  )
}
const parcelRequest = (id) => ({ method: 'GET', url, multiValueQueryString: query(id) })

class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function requireFact(ok, code) {
  if (!ok) throw new Invalid(code)
}
function clean(v) {
  requireFact(v == null || typeof v === 'string', 'INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function address(line) {
  const unit = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  let number = words.shift().replace(/^(\d+)-([A-Z])$/, '$1$2')
  if (/^[A-Z]$/.test(words[0]) && /^(?:[NS][EW]?|[EW])$/.test(words[1])) number += words.shift()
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
    TR: 'Trl',
    TRAIL: 'Trl',
    BEND: 'Bnd',
    GLEN: 'Gln',
    PASSAGE: 'Psge',
    PLAZA: 'Plz',
    VIEW: 'Vw',
    ROW: 'Row',
    PARK: 'Park',
    COVE: 'Cv',
    GREEN: 'Grn',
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
  const type = types[end] || Object.values(types).find((v) => v.toUpperCase() === end)
  const street = words.join(' ')
  const invalid =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
  requireFact(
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
  // Milwaukee County, Wisconsin is the publisher's jurisdiction. Only the parcel layer supplies municipality and ZIP.
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'WI',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Milwaukee',
    country_code: 'US',
  }
}

// The Sales History schema has a single sale slot. Split chronologically.
// A sale date is a work discriminator, not a verified instrument identity.
function events($) {
  const headers = $('table.data-table thead th')
    .toArray()
    .map((e) => $(e).text().trim())
  if (headers.join('|') !== 'Sale date|Sale price|Legal reference|Grantor|Land use code at sale')
    return null
  const sales = []
  for (const [i, tr] of $('table.data-table tbody tr').toArray().entries()) {
    const cells = $(tr).find('td')
    if (cells.length !== 5) return null
    const date = cells.eq(0).text().trim()
    if (
      date === '1/1/1900' &&
      cells.eq(1).text().trim() === '0' &&
      /^0+$/.test(cells.eq(2).text().trim())
    )
      continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!m) return null
    const day = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
    const time = Date.UTC(+m[3], +m[1] - 1, +m[2])
    if (
      time > Date.now() ||
      +m[3] < 1800 ||
      new Date(time).toISOString().slice(0, 10) !== day ||
      ['1900-01-01', '1899-12-30', '1970-01-01'].includes(day) ||
      sales.some((s) => s.day === day)
    )
      return null
    sales.push({ day, i })
  }
  return sales.sort((a, b) => a.day.localeCompare(b.day))
}

import { load } from 'cheerio'
function read(ctx) {
  const meta = ctx.input.captures,
    asm = meta.assembly,
    id = ctx.input.parcel?.parcel_identifier,
    key = meta.request_identifier
  requireFact(
    valid(id) &&
      asm?.dataset === dataset &&
      asm.assembler === 'by_parcel' &&
      asm.record_key === key &&
      Array.isArray(asm.sources) &&
      asm.sources.length === 2,
    'INVALID_ASSEMBLY',
  )
  const byName = Object.fromEntries(meta.captures.map((c) => [c.name, c]))
  function verified(name, req) {
    const c = byName[name],
      p = c?.provenance,
      source = name === 'parcel' ? 'parcels' : 'assessor',
      s = asm.sources.find((v) => v?.source_id === source)
    requireFact(
      s &&
        p?.source_id === source &&
        p.input_key === s.key &&
        p.original_name === name &&
        /^[a-f0-9]{64}$/.test(s.sha256) &&
        p.input_sha256 === s.sha256 &&
        matches(c.request, req) &&
        matches(p.original_request, req) &&
        c.type === (name === 'parcel' ? 'json' : 'html') &&
        c.path === 'captures/' + name + '.' + c.type,
      'INVALID_PROVENANCE',
    )
    const text = ctx.readCaptureBytes(name).toString()
    if (name !== 'parcel') requireFact(/<\/html>\s*$/i.test(text), 'TRUNCATED_PAGE')
    return text
  }
  const bytes = verified('parcel', parcelRequest(id))
  let data
  try {
    data = JSON.parse(bytes)
  } catch {
    throw new Invalid('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return { outcome: ctx.retry('GIS_UNAVAILABLE') }
  const a = parcel(data, id)
  requireFact(a && a.PLACENAME === 'CITY OF MILWAUKEE', 'INVALID_CITY_PARCEL')
  const search = load(verified('search', webRequest('search', id))),
    card = account(search, id)
  requireFact(card, 'WRONG_TAX_KEY')
  const $ = load(verified(history, webRequest(history, card)))
  requireFact(historyPage($, history, card), 'WRONG_CARD')
  const site = address(upper(a.SITEADRESS))
  requireFact(
    JSON.stringify(site) === JSON.stringify(address(upper(search('#T1 tbody tr td').eq(1).text()))),
    'CITY_ADDRESS_CONFLICT',
  )
  const std = upper(a.SITEADRESS_STAND)
  if (std) requireFact(JSON.stringify(site) === JSON.stringify(address(std)), 'SITE_CONFLICT')
  const num = upper(a.ADDNUM) + upper(a.ADDNUMSUFFIX)
  requireFact(
    !clean(a.ADDNUMPREFIX) &&
      num === site.street_number &&
      upper(a.STREETNAME) === site.street_name &&
      (upper(a.UNITID) || null) === site.unit_identifier &&
      (!clean(a.UNITTYPE) || site.unit_identifier),
    'SITE_CONFLICT',
  )
  const parts = [num, a.PREFIX, a.STREETNAME, a.STREETTYPE, a.SUFFIX]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  requireFact(
    JSON.stringify(address(parts)) === JSON.stringify({ ...site, unit_identifier: null }),
    'STREET_CONFLICT',
  )
  const zip = clean(a.ZIPCODE),
    plus = clean(a.ZIP4),
    place = upper(a.PLACENAME)
  requireFact(
    (!zip || /^53\d{3}$/.test(zip)) && (!plus || (zip && /^\d{4}$/.test(plus))),
    'ZIP_CONFLICT',
  )
  site.postal_code = zip || null
  site.plus_four_postal_code = plus || null
  // PLACENAME describes the assessing municipality, not a postal city.
  if (
    /^(CITY|VILLAGE|TOWN) OF [A-Z][A-Z .'-]+$/.test(place) &&
    !/(UNKNOWN|UNASSIGNED|NONE|NULL)$/.test(place)
  )
    site.municipality_name = place
  requireFact(
    Number.isFinite(a.LATITUDE) &&
      a.LATITUDE > 42.8 &&
      a.LATITUDE < 43.3 &&
      Number.isFinite(a.LONGITUDE) &&
      a.LONGITUDE > -88.25 &&
      a.LONGITUDE < -87.7,
    'INVALID_LOCATION',
  )
  const location = {
    latitude: a.LATITUDE,
    longitude: a.LONGITUDE,
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  return { id, key, a, site, property, location, search, $ }
}

const dataset = 'events',
  history = 'sales'
function facts({ $, id, key, search }) {
  const rows = events($)
  requireFact(rows, 'AMBIGUOUS_SALES')
  if (!rows.length && id === key) {
    requireFact(!/\d+\/\d+\/\d{4}/.test(search('#T1 tbody td').eq(9).text()), 'MISSING_EVENT')
    return []
  }
  const sale = rows.find((r) => id + '_' + r.day === key)
  requireFact(sale, 'MISSING_EVENT')
  const latest = search('#T1 tbody td').eq(9).text().trim()
  const [y, m, d] = rows.at(-1).day.split('-')
  requireFact(latest.startsWith(+m + '/' + +d + '/' + y), 'LATEST_SALE_CONFLICT')
  return [sale]
}
async function publish(ctx, [sale], { emit, link }) {
  // No evidence that consideration was allocated to this parcel.
  ctx.map('sales', 'table.data-table tbody tr:nth-child(' + (sale.i + 1) + ') td:first-child', {
    entity: 'sales_history',
    field: 'ownership_transfer_date',
  })
  await emit('sales_history', { ownership_transfer_date: sale.day }, 'sales')
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file_sales')
}

function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  )
}
export async function handler(ctx) {
  const captures = ctx.input.captures?.captures
  const names = ['parcel', 'search', history]
  if (
    !Array.isArray(captures) ||
    captures.length !== 3 ||
    !names.every((n) => captures.some((c) => c?.name === n))
  )
    return ctx.reject('INVALID_CAPTURE_SET')
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED')
  let r, rows
  try {
    r = read(ctx)
    if ('outcome' in r) return r.outcome
    rows = facts(r)
  } catch (e) {
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  if (!rows.length) return ctx.skip('EMPTY_HISTORY')
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to })
  const trace = (field, entity, target) =>
    ctx.map('parcel', ['features', 0, 'attributes', field], { entity, field: target })
  async function emit(type, value, source, name = type) {
    await ctx.writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  trace('PARCELID', 'property', 'parcel_identifier')
  for (const [k, v] of Object.entries({
    ADDNUM: 'street_number',
    ADDNUMSUFFIX: 'street_number',
    PREFIX: 'street_pre_directional_text',
    STREETNAME: 'street_name',
    STREETTYPE: 'street_suffix_type',
    SUFFIX: 'street_post_directional_text',
    UNITID: 'unit_identifier',
    PLACENAME: 'municipality_name',
    ZIPCODE: 'postal_code',
    ZIP4: 'plus_four_postal_code',
    STATE: 'state_code',
    CONAME: 'county_name',
  }))
    if (r.a[k]) trace(k, 'normalized_address', v)
  trace('LATITUDE', 'location', 'latitude')
  trace('LONGITUDE', 'location', 'longitude')
  ctx.map('search', '#T1 tbody tr td:first-child a', {
    entity: 'property',
    field: 'parcel_identifier',
  })
  const credit = {
    parcel: 'Wisconsin State Cartographer’s Office and DOA-WLIP, V12 parcels via Esri ArcGIS',
    search: 'City of Milwaukee assessor property search',
    values: 'City of Milwaukee previous assessments',
    sales: 'City of Milwaukee sales history',
  }
  for (const { name, request } of captures) {
    const req = 'source_http_request_' + name
    await ctx.writeJson(req, request)
    await link('source_http_request_has_source_document', req, ctx.input.capture_documents[name])
    await emit(
      'file',
      { name: credit[name], original_url: href(request), file_format: null },
      name,
      'file_' + name,
    )
  }
  await emit('property', r.property, 'parcel')
  for (const name of names) await link('property_has_file', 'property', 'file_' + name)
  await link('property_has_source_http_request', 'property', 'source_http_request_search')
  await emit('normalized_address', r.site, 'parcel')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'parcel')
  await link('property_has_location', 'property', 'location')
  await publish(ctx, rows, { emit, link, trace })
}
