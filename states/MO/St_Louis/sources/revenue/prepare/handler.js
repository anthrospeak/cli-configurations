const base = 'https://revenue.stlouisco.com/RealEstate/'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
function locator(id) {
  if (typeof id !== 'string' || !/^\d{2}[A-Z]\d{6}$/.test(id))
    throw Error('Expected a St. Louis County locator as text')
  return id
}
function address(line) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (AVE|RD|DR|CT|BLVD|ST|PL|TER|LN|HWY|WAY|CIR|PKWY|TRL|RUN|PLZ|PARK|SQ|XING|PASS|PT|CV|WALK|LOOP|PATH|HL|GLN|GRV|EXPY|TRCE|MDWS|RDG|BND|HLS|CTR|GLNS|EST|ESTS|PIKE|RIDGE|COURT|DRIVE|STREET|ROAD|PLACE|AVENUE|LANE|CIRCLE)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (!match) throw Error('Unresolved property address or unit')
  const [, number, pre, name, suffix, post, unit, city, state, zip, plus] = match
  if (
    /^9{5,}$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/[A-Z]/.test(city) ||
    /\b(NE|NW|SE|SW|N|S|E|W|APT|UNIT|STE|SUITE)\b/.test(name) ||
    /\b(UNKNOWN|UNK|UNNAMED|N A|NA|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO STREET|NO NAME|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|UNINCORPORATED|PO BOX|BOX|XXX+)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit && /^[0-]+$/.test(unit)) ||
    zip === '00000'
  )
    throw Error('Placeholder or ambiguous address')
  const long = {
    RIDGE: 'Rdg',
    COURT: 'Ct',
    DRIVE: 'Dr',
    STREET: 'St',
    ROAD: 'Rd',
    PLACE: 'Pl',
    AVENUE: 'Ave',
    LANE: 'Ln',
    CIRCLE: 'Cir',
  }
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: long[suffix] || suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit || null,
    city_name: city.replace(/\./g, ''),
    state_code: state,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    country_code: 'US',
    route_number: null,
  }
}
function report($, id, year) {
  const one = (selector) => {
    const elements = $(selector)
    if (elements.length !== 1) throw Error('Missing or duplicate ' + selector)
    return clean(elements.text())
  }
  const own = (key) => one('[id$="OwnLeg_lab' + key + '"]')
  if (
    one('[id$="contentHeaderCenter"]') !== 'ST. LOUIS COUNTY, MISSOURI' ||
    one('title') !== 'PRINT ALL: ' + id + ' - ' + year ||
    own('LocatorNum') !== id ||
    own('TaxYear') !== year ||
    !/^20\d{2}$/.test(year) ||
    $('form').attr('action') !== 'PrintAll.aspx?LocatorNum=' + id ||
    $('.CatDataSubTitle').length < 3
  )
    throw Error('Unexpected county report or locator')
  $('.CatDataSubTitle').each((_, el) => {
    const title = clean($(el).text())
    if (
      ![id, id + ' - ' + year, id + ' - ALL AVAILABLE YEARS', id + ' - ' + year + ' - CARD 1'].includes(
        title,
      )
    )
      throw Error('Conflicting report section')
  })
  const line = one('h4.text-center')
  $('br').replaceWith(', ')
  if (own('TaxAddr') !== line) throw Error('Conflicting situs in report')
  const site = address(line)
  const municipality = own('CityName')
  if (
    site.state_code !== 'MO' ||
    !/^63[01]\d{2}$/.test(site.postal_code) ||
    /^(?:CITY OF )?(ST\.?|SAINT) LOUIS(?: CITY)?$/.test(municipality)
  )
    throw Error('Outside St. Louis County')
  site.county_name = 'St. Louis'
  if (municipality && municipality !== 'UNINCORPORATED' && !/UNKNOWN|NONE|N\/A/.test(municipality))
    site.municipality_name = municipality
  return { site, own, line }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = locator(input.parcel_id)
  async function request(page, data, query = {}) {
    const req = {
      url: base + page + '.aspx',
      method: data ? 'POST' : 'GET',
      multiValueQueryString: query,
    }
    if (data) {
      req.headers = { 'content-type': 'application/x-www-form-urlencoded' }
      req.body = Object.entries(data)
        .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
        .join('&')
    }
    const res = await tools.http.request(req)
    if (res.status !== 200) throw Error(page + ' HTTP ' + res.status)
    return { res, $: tools.cheerio.load(res.text()) }
  }
  // WebForms navigation stays in memory. The county's printable report stands alone.
  function form($) {
    const fields = {}
    $('input[name]').each((_, el) => {
      const type = $(el).attr('type')
      if (
        type === 'hidden' ||
        type === 'text' ||
        (type === 'radio' && $(el).attr('checked') !== undefined)
      )
        fields[$(el).attr('name')] = $(el).val() || ''
    })
    if (!fields.__VIEWSTATE) throw Error('Missing public search form')
    return fields
  }
  const start = form((await request('SearchInput')).$)
  const main = 'ctl00$MainContent$'
  const loading = await request('SearchResults', {
    ...start,
    [main + 'SearchType']: 'rbutLocatorNum',
    [main + 'tboxLocatorNum']: id,
    [main + 'butFind']: 'Search',
  })
  const next = form(loading.$)
  if (next[main + 'hidLocator'] !== id) throw Error('Search locator mismatch')
  const results = await request('SearchResults', next)
  const rows = results.$('td[data-title="Locator"]')
  if (rows.length !== 1 || clean(rows.text()) !== id) throw Error('Expected one matching locator')
  const keys = new Set()
  results.$('[onclick*="ShowParcelData"]').each((_, el) => {
    const m = /ShowParcelData\('([^']+)',\s*'([^']+)'/.exec(results.$(el).attr('onclick'))
    if (!m || m[1] !== id) throw Error('Search result conflict')
    keys.add(m[2])
  })
  if (keys.size !== 1) throw Error('Ambiguous county record key')
  const assessment = await request(
    'AsmtInfo',
    { ...form(results.$), hidLocatorNum: id, hidELN: [...keys][0] },
    { Locator: [id] },
  )
  const data = form(assessment.$)
  if (
    data.hidLocatorNum !== id ||
    !keys.has(data.hidELN) ||
    data.hidCardNum !== '1' ||
    data.hidMaxCardNum !== '1' ||
    !/^20\d\d$/.test(data.hidTaxYear)
  )
    throw Error('Wrong assessment, missing data or multiple cards')
  // hidELN is the public, session-independent encoded parcel key printed on the search row.
  const selection = {
    hidLocatorNum: id,
    hidELN: data.hidELN,
    hidTaxYear: data.hidTaxYear,
    hidCardNum: data.hidCardNum,
  }
  for (const flag of ['hidINL', 'hidISL', 'hidICL', 'hidINC', 'hidINY']) {
    if (!/^(True|False)$/.test(data[flag])) throw Error('Unexpected report options')
    selection[flag] = data[flag]
  }
  const print = await request('PrintAll', selection, { LocatorNum: [id] })
  const { line } = report(print.$, id, data.hidTaxYear)
  if (line !== clean(data.hidPropAddress)) throw Error('Property address changed')
  await tools.capture.save('report', print.res)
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
