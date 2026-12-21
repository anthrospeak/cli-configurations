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

const dataset = 'assessments',
  history = 'values'
function amount(s) {
  requireFact(/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s), 'INVALID_VALUE')
  const n = Number(s.replaceAll(',', ''))
  requireFact(Number.isSafeInteger(n), 'INVALID_VALUE')
  return n
}
function facts({ id, key, $, search, a }) {
  requireFact(
    key === id &&
      $('table.data-table thead th')
        .toArray()
        .map((e) => $(e).text().trim())
        .join('|') === 'Year|Code|Building|Yard items|Land value|Category|Total',
    'INVALID_ASSESSMENT_TABLE',
  )
  const years = new Map()
  for (const [i, tr] of $('table.data-table tbody tr').toArray().entries()) {
    const cells = $(tr)
      .find('td')
      .toArray()
      .map((td) => $(td).text().trim())
    const [year, , building, yard, land, category, total] = cells
    requireFact(
      cells.length === 7 &&
        /^\d{4}$/.test(year) &&
        +year >= 1900 &&
        +year <= new Date().getUTCFullYear() &&
        ['FV', 'PostReval', ''].includes(category),
      'INVALID_ASSESSMENT',
    )
    const row = {
      tax_year: +year,
      property_building_amount: amount(building),
      property_land_amount: amount(land),
      property_assessed_value_amount: amount(total),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    // The city separates yard items from buildings. Retain them only in the total.
    requireFact(
      row.property_building_amount + row.property_land_amount + amount(yard) ===
        row.property_assessed_value_amount,
      'UNBALANCED_VALUE',
    )
    const old = years.get(year)
    requireFact(!old || JSON.stringify(old.row) === JSON.stringify(row), 'CONFLICTING_YEAR')
    if (!old || category === 'FV') years.set(year, { i, row, category })
  }
  const rows = [...years.values()].sort((x, y) => x.row.tax_year - y.row.tax_year)
  requireFact(rows.length, 'MISSING_ASSESSMENTS')
  requireFact(
    rows.every(
      ({ row, category }, j) => category === 'FV' && row.tax_year === rows[0].row.tax_year + j,
    ),
    'INCOMPLETE_HISTORY',
  )
  const current = search('#T1 tbody td').eq(4).text().trim()
  requireFact(
    current.startsWith('$') &&
      amount(current.slice(1)) === rows.at(-1).row.property_assessed_value_amount,
    'LATEST_VALUE_CONFLICT',
  )
  const roll = years.get(a.TAXROLLYEAR)
  requireFact(
    [a.LNDVALUE, a.IMPVALUE, a.CNTASSDVALUE].every((v) => Number.isSafeInteger(v) && v >= 0) &&
      roll &&
      roll.row.property_land_amount === a.LNDVALUE &&
      roll.row.property_assessed_value_amount === a.CNTASSDVALUE &&
      a.LNDVALUE + a.IMPVALUE === a.CNTASSDVALUE,
    'ROLL_CONFLICT',
  )
  if (a.ESTFMKVALUE != null) {
    requireFact(Number.isSafeInteger(a.ESTFMKVALUE) && a.ESTFMKVALUE >= 0, 'INVALID_MARKET')
    roll.row.property_market_value_amount = a.ESTFMKVALUE
  }
  if (a.NETPRPTA != null) {
    requireFact(
      Number.isFinite(a.NETPRPTA) &&
        a.NETPRPTA >= 0 &&
        Number.isFinite(a.GRSPRPTA) &&
        a.GRSPRPTA >= a.NETPRPTA,
      'INVALID_NET_TAX',
    )
    roll.row.yearly_tax_amount = a.NETPRPTA
  }
  return rows
}
async function publish(ctx, rows, { emit, link, trace }) {
  for (const { row, i } of rows) {
    const name = 'tax_' + row.tax_year
    for (const [n, field] of [
      [1, 'tax_year'],
      [3, 'property_building_amount'],
      [5, 'property_land_amount'],
      [7, 'property_assessed_value_amount'],
    ])
      ctx.map(
        'values',
        'table.data-table tbody tr:nth-child(' + (i + 1) + ') td:nth-child(' + n + ')',
        { entity: name, field },
      )
    await emit('tax', row, 'values', name)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file_values')
    if (row.yearly_tax_amount != null || row.property_market_value_amount != null) {
      if (row.yearly_tax_amount != null) trace('NETPRPTA', name, 'yearly_tax_amount')
      if (row.property_market_value_amount != null)
        trace('ESTFMKVALUE', name, 'property_market_value_amount')
      await link('tax_has_source_http_request', name, 'source_http_request_parcel')
      await link('tax_has_file', name, 'file_parcel')
    }
  }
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
