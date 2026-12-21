import { load } from 'cheerio'
const modes = [
  'profileall_clermont',
  'value_history',
  'valuesall_current',
  'taxsum_clermont',
  'tax_summary_prior',
]
const url =
  'https://www.clermontauditorrealestate.org/_web/datalets/datalet.aspx'
const pinPattern = /^\d{6}\.\d{3}\.$/
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function table($, label, optional = false) {
  const t = $('table[id]').filter((_, e) => tidy($(e).attr('id')) === label)
  if (!t.length && optional) return []
  if (t.length !== 1) throw Error('Expected one table: ' + label)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((c) => tidy($(c).text())),
    )
    .filter((row) => row.some(Boolean))
}
function pairs($, label) {
  const fields = table($, label).filter((row) => row[0])
  if (
    fields.some((r) => r.length !== 2) ||
    new Set(fields.map((r) => r[0])).size !== fields.length
  )
    throw Error('Ambiguous fields: ' + label)
  return Object.fromEntries(fields)
}
function identify($, mode, card, id, profile) {
  function field(key) {
    const f = $('#' + key)
    if (f.length !== 1) throw Error('Missing ' + key)
    return f.val()
  }
  const year = field('hdTaxYear')
  const header = tidy($('h1 td.DataletHeaderTop').text())
  const street = tidy($('h1 td.DataletHeaderBottom[align="right"]').text())
  if (
    !pinPattern.test(id) ||
    field('hdPin') !== id ||
    field('hdXPin') !== id ||
    header !== 'PARID: ' + id ||
    field('hdJur') !== '000' ||
    field('hdMode') !== mode.toUpperCase() ||
    field('hdCard') !== String(card) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Clermont County') ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE)\b|[&,/]/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  if (profile && (profile.street !== street || profile.year !== year))
    throw invalidSourceRecord;
  if (mode === 'profileall_clermont') {
    const site = pairs($, 'Parcel')
    if (
      site.Address !== street ||
      !Object.hasOwn(site, 'Unit #') ||
      site['Taxing District'] !== id.slice(0, 2) ||
      site['Tax Roll'] !== 'RP_OH'
    )
      throw invalidSourceRecord;
  }
  return { street, year, id }
}
function nextCard($, mode, card, { year, id }) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href')
  const prefix =
    '../Datalets/Datalet.aspx?mode=' +
    mode +
    '&UseSearch=no&pin=' +
    id +
    '&jur=000&taxyr=' +
    year +
    '&card=' +
    (card + 1) +
    '&item=0&State='
  if (
    mode !== 'sales_clermont' ||
    next.length !== 1 ||
    card >= 60 ||
    !href.startsWith(prefix)
  )
    throw Error('Unexpected additional card or navigation conflict: ' + mode)
  const state = /^([\d|]+)&items=1$/.exec(href.slice(prefix.length))?.[1]
  if (!state) throw Error('Unexpected sales navigation')
  return {
    jur: ['000'],
    taxyr: [year],
    card: [String(card + 1)],
    item: ['0'],
    State: [state],
    items: ['1'],
  }
}
const query = (mode, id, extra) => ({
  mode: [mode],
  UseSearch: ['no'],
  pin: [id],
  ...extra,
})
const keyFor = (mode, card) =>
  mode.replaceAll('_', '-') + (card > 1 ? '-' + card : '')
function address(line, unit = '') {
  const parsed =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT |UNIT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|UNDEFINED|NOT AVAILABLE|NO SITUS|NO STREET|UNDEVELOPED|UNADDRESSED)\b/.test(
      line + ' ' + unit,
    )
  )
    throw invalidSourceRecord;
  const words = parsed[2].split(' ')
  const dir = (w) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(w)
  const post = dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  if (
    !/^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  )
    throw invalidSourceRecord;
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(dir) ||
    !/[A-Z]/.test(words.join('')) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR|\d+)\b/.test(words.join(' '))
  )
    throw invalidSourceRecord;
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^0+$/.test(unit) ||
      (parsed[3] && unit !== parsed[3]))
  )
    throw invalidSourceRecord;
  const supplied = unit || parsed[3] || null
  if (
    supplied &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(supplied) || /^0+$/.test(supplied))
  )
    throw Error('Unit invalid')
  return {
    street_number: parsed[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: supplied,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Clermont',
    state_code: 'OH',
    country_code: 'US',
  }
}
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
    throw Error('Invalid amount ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (k) => 'source_http_request_' + k.replaceAll('-', '_')
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, source(key))
  }
  const pages = {},
    requests = {},
    captures = input.captures.captures
  const primary = 'profileall-clermont'
  let profile
  for (const mode of modes) {
    let extra = {}
    for (let card = 1; extra; card++) {
      const key = keyFor(mode, card)
      const matches = captures.filter((c) => c.name === key)
      if (matches.length !== 1) throw Error('Missing or duplicate page: ' + key)
      const request = matches[0].request
      const q = request.multiValueQueryString
      const $ = load(await readCapture(key))
      const page = identify(
        $,
        mode,
        card,
        profile?.id ?? $('#hdPin').val(),
        profile,
      )
      if (
        $('#hdXJur').val() !== '000' ||
        ($('#hdXTaxYr').val() && $('#hdXTaxYr').val() !== page.year)
      )
        throw invalidSourceRecord;
      profile ??= page
      const expected = query(mode, page.id, extra)
      if (
        request.url !== url ||
        request.method !== 'GET' ||
        Object.keys(q).length !== Object.keys(expected).length ||
        Object.entries(expected).some(
          ([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v),
        )
      )
        throw Error('Wrong parcel request')
      requests[key] = request
      pages[key] = $
      extra = nextCard($, mode, card, page)
    }
  }
  if (Object.keys(pages).length !== captures.length)
    throw invalidSourceRecord;
  for (const [key, request] of Object.entries(requests)) {
    await writeJson(source(key), request)
    await link(
      'source_http_request_has_source_document',
      source(key),
      input.capture_documents[key],
    )
  }
  async function fileFor(key) {
    const name = 'file_' + key.replaceAll('-', '_')
    // Keep the terminal PIN dot inside the query, away from URL punctuation trimming.
    const query = Object.entries(requests[key].multiValueQueryString)
      .reverse()
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
      .join('&')
    await emit(
      'file',
      name,
      {
        name: 'Clermont County Auditor ' + profile.id + ' ' + key,
        original_url: url + '?' + query,
      },
      key,
    )
    await link('property_has_file', 'property', name)
    return name
  }
  const { street, id, year } = profile
  const site = pairs(pages[primary], 'Parcel')
  const desc = pairs(pages[primary], 'Legal')
  const legal = ['Legal Desc 1', 'Legal Desc 2', 'Legal Desc 3']
    .map((k) => desc[k])
    .filter(Boolean)
    .join(' ')
  const use = site['Land Use Code']
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: /SINGLE FAMILY DWELLING/.test(use)
      ? 'SingleFamily'
      : /VACANT/.test(use)
        ? 'VacantLand'
        : 'LandParcel',
    property_usage_type:
      site.Class === 'RESIDENTIAL' ? 'Residential' : undefined,
  }
  async function emitProperty(...extra) {
    await emit('property', 'property', property, primary, ...extra)
    await emit(
      'normalized_address',
      'normalized_address',
      address(street, site['Unit #']),
      primary,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const lotId = /\bLOT ([A-Z0-9-]+)\b/.exec(legal)
    const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)
    const single =
      !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal) &&
      (legal.match(/\bLOT\b/g) || []).length === 1
    await emit(
      'location',
      'location',
      {
        township: null,
        range: null,
        section: null,
        lot: single ? lotId?.[1] || null : null,
        block: single ? block?.[1] || null : null,
      },
      primary,
    )
    await link('property_has_location', 'property', 'location')
    await fileFor(primary)
  }
  await emitProperty()
  const years = new Map()
  function tax(y) {
    if (!/^(19|20)\d\d$/.test(y) || y > year) throw invalidSourceRecord;
    if (!years.has(y))
      years.set(y, {
        tax_year: Number(y),
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
    return years.get(y)
  }
  const history = 'value-history',
    current = 'valuesall-current',
    prior = 'tax-summary-prior',
    charges = 'taxsum-clermont'
  const values = table(pages[history], 'Value History')
  if (
    values.shift()?.join('|') !==
      'Tax Year|Tax Roll|Land|Building|Total|CAUV' ||
    !values.length
  )
    throw invalidSourceRecord;
  for (const row of values) {
    const [y, roll] = row
    if (row.length !== 6 || roll !== 'RP_OH' || years.has(y))
      throw invalidSourceRecord;
    const [land, building, total, cauv] = row.slice(2).map(amount)
    if (land + building !== total) throw Error('Valuation total conflict')
    Object.assign(tax(y), {
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: total,
      agricultural_valuation_amount: cauv,
    })
  }
  const now = years.get(year)
  const app = pairs(pages[current], 'Appraised Value ' + year + ' (100%)')
  const assessed = pairs(pages[current], 'Assessed Value ' + year + ' (35%)')
  if (
    !now ||
    amount(app['Land Value']) !== now.property_land_amount ||
    amount(app['Building Value']) !== now.property_building_amount ||
    amount(app['Total Value']) !== now.property_market_value_amount ||
    amount(app.CAUV) !== now.agricultural_valuation_amount ||
    amount(assessed['Land Value']) + amount(assessed['Building Value']) !==
      amount(assessed['Total Value'])
  )
    throw invalidSourceRecord;
  now.property_assessed_value_amount = amount(assessed['Total Value'])
  if (site['Gross Tax Rate']) {
    if (!/^\d+(?:\.\d+)?$/.test(site['Gross Tax Rate']))
      throw invalidSourceRecord;
    now.millage_rate = Number(site['Gross Tax Rate'])
  }
  const annual = table(pages[charges], 'Tax History', true)
  if (
    annual.length
      ? annual.shift().join('|') !==
        'Year|Project Number|Delinquent Amount|1st Half Amount|2nd Half Amount|Total'
      : !pages[charges]('body').text().includes('-- No Data --')
  )
    throw invalidSourceRecord;
  const cents = (s) => {
    if (!/^-?\$(?:\d{1,3}(?:,\d{3})+|\d*)\.\d\d$/.test(s))
      throw Error('Invalid tax charge')
    return Number(s.replace(/[$,.]/g, ''))
  }
  const annualKeys = new Map()
  for (const row of annual) {
    const [y, project] = row
    const [delinquent, first, second, total] = row.slice(2).map(cents)
    if (row.length !== 6 || first + second + delinquent !== total)
      throw invalidSourceRecord;
    // Project assessments and delinquent carryover are not current real tax.
    if (project !== 'REAL') continue
    if (annualKeys.has(y) || first + second < 0)
      throw Error('Ambiguous real tax')
    tax(y).yearly_tax_amount = (first + second) / 100
    annualKeys.set(y, charges)
  }
  const prev = table(pages[prior], 'Tax Summary (Prior Year)', true)
  if (prev.length) {
    if (
      prev.shift().join('|') !==
      'Rolltype|Effective Year|Project|Cycle|Original Charge|Adjustments|Payments|Total'
    )
      throw invalidSourceRecord;
    const totals = prev.pop()
    const sum = [0, 0, 0, 0]
    let real = 0
    const halves = new Set()
    const previous = String(Number(year) - 1)
    for (const row of prev) {
      const [roll, y, project, cycle] = row
      const nums = row.slice(4).map(cents)
      if (
        row.length !== 8 ||
        roll !== 'RP_OH' ||
        y !== previous ||
        nums[0] + nums[1] + nums[2] !== nums[3]
      )
        throw invalidSourceRecord;
      nums.forEach((n, i) => (sum[i] += n))
      if (project) continue
      if (!['1', '2'].includes(cycle) || halves.has(cycle))
        throw Error('Ambiguous cycle')
      halves.add(cycle)
      real += nums[0] + nums[1]
    }
    if (
      totals?.[0] !== 'Total:' ||
      totals.length !== 8 ||
      sum.some((v, i) => v !== cents(totals[i + 4])) ||
      halves.size !== 2 ||
      real < 0 ||
      annualKeys.has(previous)
    )
      throw Error('Prior summary total conflict')
    tax(previous).yearly_tax_amount = real / 100
    annualKeys.set(previous, prior)
  } else if (
    (years.size > 1 || pages[prior]('.DataletData').length) &&
    !pages[prior]('body').text().includes('-- No Data --')
  )
    throw invalidSourceRecord;
  const files = {}
  for (const key of [history, current, charges, prior])
    files[key] = await fileFor(key)
  for (const [y, record] of years) {
    const name = 'tax_' + y
    const keys = [
      ...(record.property_building_amount !== null ? [history] : []),
      ...(annualKeys.has(y) ? [annualKeys.get(y)] : []),
      ...(y === year ? [current, primary] : []),
    ]
    await emit('tax', name, record, ...keys)
    await link('property_has_tax', 'property', name)
    for (const k of keys)
      if (files[k]) await link('tax_has_file', name, files[k])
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["oby-clermont","residential","sales-clermont","sales-clermont-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
