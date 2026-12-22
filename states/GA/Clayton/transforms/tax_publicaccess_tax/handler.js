import { load } from 'cheerio'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (s) => tidy(s).toUpperCase()
function street(line) {
  const tokens = upper(line).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    !/[A-Z]/.test(tokens.join('')) ||
    /\b(?:UNASSIGNED|UNKNOWN|NONE|NULL|TBD|VACANT|NO ADDRESS|UNAVAILABLE|N\/A|UNDETERMINED|NOT ASSIGNED|UNNAMED)\b|[,&/]/.test(
      upper(line),
    ) ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw invalidSourceRecord;
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    PLACE: 'PL',
    DRIVE: 'DR',
    TRACE: 'TRCE',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  const last = tokens[tokens.length - 1]
  const suffix = suffixes[last] || last
  const hasSuffix =
    tokens.length > 1 &&
    /^(ST|RD|PL|DR|TRCE|CIR|AVE|CT|LN|BLVD|TRL|PKWY|HWY|TER|WAY|PT|CV|XING|PASS|RDG|PLZ|WALK|PATH|RUN|SQ|BND|GLN|LOOP|VW|HL|CRK|GRV|MNR|MDW|VLY|PARK|HTS|LNDG|SPGS|LK)$/.test(
      suffix,
    )
  if (hasSuffix) tokens.pop()
  const pre = tokens.length > 1 && dir(tokens[0]) ? tokens.shift() : null
  if (!tokens.length || tokens.some(dir)) throw Error('Ambiguous street direction')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
  }
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}

const root = 'https://publicaccess.claytoncountyga.gov'
async function cards({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const required = ['dek-profile', 'value-history-main', 'tax-by-authority']
  const names = new Set(captures.map((c) => c.name))
  if (
    names.size !== captures.length ||
    required.some((key) => !names.has(key)) ||
    captures.some((c) => !required.includes(c.name) && !/^dek-profile-(\d{4})$/.test(c.name))
  )
    throw invalidSourceRecord;
  const req = (n) => captures.find((c) => c.name === n).request
  const tables = {},
    profiles = new Map()
  let id, year, site, primary
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  for (const { name: key, request } of captures) {
    if (request.method !== 'GET' || !request.url.startsWith(root + '/'))
      throw Error('Unexpected Clayton request')
    await writeJson(source(key), request)
    const doc = input.capture_documents?.[key]
    if (doc) await link('source_http_request_has_source_document', source(key), doc)
    if (key === 'report' || key === 'transfers') continue
    const q = request.multiValueQueryString
    const $ = load(await readCapture(key))
    const prior = /^dek-profile-(\d{4})$/.exec(key)?.[1]
    const mode = prior ? 'dek_profile' : key.replace(/-/g, '_')
    const pin = $('#hdXPin').attr('value')
    const line = $('h1 td.DataletHeaderBottom[align="right"]')
    const current = upper(line.text())
    const y = $('#hdXTaxYr').attr('value')
    if (
      request.url !== root + '/Datalets/Datalet.aspx' ||
      !/^\d{5}[A-Z]? [A-Z0-9]{4,7}$/.test(pin) ||
      String(q.pin) !== pin ||
      $('#hdPin').attr('value') !== pin ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + pin ||
      String(q.mode) !== mode ||
      $('#hdMode').attr('value') !== upper(mode) ||
      line.length !== 1 ||
      !current ||
      (id && id !== pin) ||
      (site && site !== current) ||
      !/^\d{4}$/.test(y) ||
      $('#hdTaxYear').attr('value') !== y ||
      (prior || year || y) !== y ||
      q.taxyr?.[0] !== prior
    )
      throw invalidSourceRecord;
    if (!prior && (!year || key === required[0])) {
      primary = key
      year = y
    }
    id = pin
    site = current
    if (
      !$('div[id^="datalet_div"]').length &&
      !(
        ['oby', 'permits_summary', 'tax_by_authority'].includes(mode) &&
        /-- No Data --/.test($('.holder').text())
      )
    )
      throw invalidSourceRecord;
    const sections = {}
    $('div[id^="datalet_div"]').each((_, div) => {
      const key = $(div).attr('name')
      const rows = []
      $(div)
        .find('table[id] tr')
        .each((_, tr) => {
          const cells = $(tr)
            .children('td')
            .toArray()
            .map((td) => tidy($(td).text()))
          if (cells.some(Boolean)) rows.push(cells)
        })
      if (sections[key] || (!prior && tables[key])) throw Error('Duplicate section ' + key)
      sections[key] = rows
      if (!prior) tables[key] = rows
    })
    if (mode === 'dek_profile') {
      const summary = Object.fromEntries(sections.DEK_PROFILE || [])
      const status = sections.DEK_PROF_C1
      if (
        summary['Tax Year'] !== y ||
        profiles.has(y) ||
        status?.length !== 2 ||
        !/^Total *Millage Rate$/.test(status[0][5])
      )
        throw invalidSourceRecord;
      profiles.set(y, {
        source: key,
        rate: number(status[1][5]),
        billing: sections.DEK_PROF_C6,
        assessed: number(sections.DEK_PROF_C7?.slice(-1)[0]?.[2]),
        district: summary['Tax District/Description'],
        code: Object.fromEntries(sections.DEK_PROF_C2_2 || []).Exemptions,
      })
      if (!prior)
        for (const opt of $('#DTLNavigator_ddTaxYear option').toArray()) {
          const other = $(opt).attr('value')
          if (other !== y && !captures.some((c) => c.name === 'dek-profile-' + other))
            throw invalidSourceRecord;
        }
    }
  }
  if (!id || !year) throw invalidSourceRecord;
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  // The right-hand parcel header supplies the situs street. The owner table gives mailing data only.
  await emit(
    'normalized_address',
    'normalized_address',
    {
      ...street(site),
      city_name: null,
      postal_code: null,
      plus_four_postal_code: null,
      state_code: 'GA',
      country_code: 'US',
      county_name: 'Clayton',
      route_number: null,
      unit_identifier: null,
    },
    primary,
  )
  async function property(extra = {}, ...sources) {
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: null,
        ...extra,
      },
      ...new Set([primary, ...sources]),
    )
    await link('property_has_address', 'property', 'normalized_address')
    // Required location relation. The header gives no survey or plat fields.
    await emit(
      'location',
      'location',
      { township: null, range: null, section: null, block: null },
      primary,
    )
    await link('property_has_location', 'property', 'location')
  }
  async function file(mode, label) {
    const key = mode.replace(/_/g, '-')
    await emit(
      'file',
      'file',
      {
        name: 'Clayton County ' + label + ' ' + id,
        original_url: req(key).url + '?mode=' + mode + '&UseSearch=no&pin=' + encodeURIComponent(id),
      },
      key,
    )
    await link('property_has_file', 'property', 'file')
  }
  return { rows, fields, year: +year, property, file, id, site, profiles, emit, link, req, readCapture }
}
// Tax Commissioner amounts are cycle bills including charges to date. Paid
// and due columns are neither additional taxes nor original assessments.
async function assessments({ year, rows, fields, emit, link, profiles }) {
  if (number(fields('DEK_PROFILE')['Tax Year']) !== year) throw invalidSourceRecord;
  const totals = new Map()
  const cycles = new Set()
  function entry(y) {
    if (!/^\d{4}$/.test(y)) throw Error('Bad tax year')
    if (!totals.has(y))
      totals.set(y, {
        tax_year: Number(y),
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
    return totals.get(y)
  }
  for (const [y, cycle, billed] of rows('DEK_PROF_C6')) {
    const key = y + '/' + cycle
    if (cycles.has(key) || number(billed) === null) throw Error('Duplicate or empty bill')
    cycles.add(key)
    const tax = entry(y)
    tax.yearly_tax_amount = Math.round(((tax.yearly_tax_amount || 0) + number(billed)) * 100) / 100
    const rate = profiles.get(y)?.rate
    if (rate != null) tax.millage_rate = rate
  }
  if (!cycles.size || !totals.has(String(year))) throw invalidSourceRecord;
  const bill = profiles.get(String(year)).billing
  const total = bill[bill.length - 1]
  if (
    !/^Total:?$/i.test(total[0]) ||
    Math.round(number(total[2]) * 100) !==
      [...totals.values()].reduce((n, t) => n + Math.round(t.yearly_tax_amount * 100), 0)
  )
    throw Error('Tax billing total mismatch')
  if (!rows('VALUE_HISTORY_MAIN').length || !rows('VALUE_HIST_ASMT').length)
    throw invalidSourceRecord;
  for (const [y, land, building, , total] of rows('VALUE_HISTORY_MAIN')) {
    const tax = entry(y)
    if (tax.property_market_value_amount !== undefined) throw invalidSourceRecord;
    tax.property_building_amount = number(building)
    if (land) tax.property_land_amount = number(land)
    if (total) tax.property_market_value_amount = number(total)
  }
  for (const [y, , , assessed] of rows('VALUE_HIST_ASMT')) {
    if (!assessed || entry(y).property_assessed_value_amount != null)
      throw Error('Duplicate or missing assessment')
    entry(y).property_assessed_value_amount = number(assessed)
  }
  for (const [y, profile] of profiles) {
    if (
      JSON.stringify(profile.billing) !== JSON.stringify(bill) ||
      !totals.has(y) ||
      (profile.assessed != null && profile.assessed !== totals.get(y).property_assessed_value_amount)
    )
      throw invalidSourceRecord;
  }
  for (const [y, tax] of totals) {
    const sources = []
    const profile = profiles.get(y)
    if (profile && profile.source !== 'dek-profile') sources.push(profile.source)
    if (tax.yearly_tax_amount != null) sources.push('dek_profile')
    if (tax.property_market_value_amount != null || tax.property_assessed_value_amount != null)
      sources.push('value_history_main')
    if (!sources.length) throw Error('Empty assessment')
    const name = 'tax_' + y
    await emit('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
  }
}
// Only published H1 and H5 categories. Neither implies a dollar amount.
function exemption(code) {
  return { H1: 'Homestead', H5: 'Wid/Vet/Dis' }[code]
}

async function mapPreparedRecord(ctx) {
  const c = await cards(ctx)
  const residential = / - Residential/.test(c.fields('DEK_PROF_C2_2')['Property Class'])
  await c.property(residential ? { property_usage_type: 'Residential' } : {})
  await c.file('dek_profile', 'Tax Commissioner summary')
  await assessments(c)
  const code = c.profiles.get(String(c.year)).code
  if (exemption(code)) {
    await c.emit(
      'tax_exemption',
      'tax_exemption',
      { exemption_type: exemption(code), tax_year: c.year },
      'dek_profile',
    )
    await c.link('tax_has_exemptions', 'tax_' + c.year, 'tax_exemption')
  }
  // The group has one direct authority edge. Retain all other current codes
  // via their source links. GOV credits repeat the taxing authority.
  const seen = new Map()
  for (const [i, [code, , title]] of c.rows('TAX_BY_AUTHORITY').entries()) {
    if (!code || !title) throw Error('Incomplete authority')
    if (seen.has(code) && seen.get(code) !== title) throw Error('Conflicting authority')
    if (seen.has(code)) continue
    seen.set(code, title)
    const name = 'tax_authority_' + i
    const category = /^COUNTY/.test(code)
      ? 'County'
      : /^SCHOOL/.test(code)
        ? 'School District'
        : /^FIRE/.test(code)
          ? 'Fire District'
          : /CITY/.test(title)
            ? 'Municipal'
            : null
    await c.emit(
      'tax_authority',
      name,
      { authority_name: title, authority_account_identifier: code, authority_category: category },
      'tax_by_authority',
    )
    if (code === 'COUNTY - OPER') {
      await c.link('property_has_tax_authority', 'property', name)
      await c.link('tax_has_authority', 'tax_' + c.year, name)
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
