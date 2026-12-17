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
    !/^\d+[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw Error('Expected an unambiguous street without a unit')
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

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (n) => captures.find((c) => c.name === n).request
  const data = JSON.parse(await readCapture('gis'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.parcelid
  if (
    !id ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    req('gis').multiValueQueryString.where[0] !== "parcelid='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    upper(row.siteaddres) !== upper(row.streetno + ' ' + row.streetname) ||
    !row.sitecity ||
    !/^\d{5}$/.test(row.sitezip5)
  )
    throw Error('Conflicting or incomplete Clayton parcel')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  const address = {
    ...street(row.siteaddres),
    city_name: upper(row.sitecity),
    postal_code: row.sitezip5,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Clayton',
    route_number: null,
    unit_identifier: null,
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { emit, link, row, feature, id, req, address, captures }
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}
async function cards(ctx) {
  const c = await context(ctx)
  const { id, req, row, emit, link } = c
  const tables = {}
  let year
  for (const { name: key } of c.captures) {
    const name = key.replace(/-/g, '_')
    if (name === 'gis') continue
    const q = req(key).multiValueQueryString
    const $ = load(await ctx.readCapture(key))
    if (
      q.mode[0] !== name ||
      q.pin[0] !== id ||
      $('#hdXPin').attr('value') !== id ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + id ||
      upper($('h1 td.DataletHeaderBottom').last().text()) !== upper(row.siteaddres) ||
      upper($('input[name="hdMode"]').attr('value')) !== upper(name)
    )
      throw Error('Wrong parcel, street or card mode for ' + name)
    const cardYear = number($('#hdXTaxYr').attr('value'))
    if (!cardYear || (year && year !== cardYear)) throw Error('Mismatched tax years')
    year = cardYear
    if (!$('div[id^="datalet_div"]').length && !/-- No Data --/.test($('.holder').text()))
      throw Error('Missing parcel tables')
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
      if (tables[key]) throw Error('Ambiguous data section ' + key)
      tables[key] = rows
    })
  }
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  async function property(extra = {}, ...sources) {
    const single = upper(row.landused) === 'RESIDENTIAL 1 FAMILY'
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: single ? 'SingleFamily' : 'LandParcel',
        ...(single ? { property_usage_type: 'Residential', number_of_units: 1 } : {}),
        property_legal_description_text: tidy(row.lot) || null,
        subdivision: tidy(row.subdname) || null,
        ...extra,
      },
      'gis',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const point = c.feature.centroid
    if (
      !Number.isFinite(point?.x) ||
      !Number.isFinite(point?.y) ||
      point.x < -85 ||
      point.x > -83 ||
      point.y < 33 ||
      point.y > 34
    )
      throw Error('Invalid geographic centroid')
    await emit(
      'location',
      'location',
      {
        longitude: point.x,
        latitude: point.y,
        township: null,
        range: null,
        section: null,
        block: null,
        lot: /^LOT (\d+[A-Z]?)$/.exec(upper(row.lot))?.[1] || null,
      },
      'gis',
    )
    await link('property_has_location', 'property', 'location')
  }
  async function file(mode, label) {
    await emit(
      'file',
      'file',
      {
        name: 'Clayton County ' + label + ' ' + id,
        original_url:
          req(mode.replace(/_/g, '-')).url +
          '?mode=' +
          mode +
          '&UseSearch=no&pin=' +
          encodeURIComponent(id),
      },
      mode,
    )
    await link('property_has_file', 'property', 'file')
  }
  return { ...c, fields, rows, year, property, file }
}

// Tax Commissioner amounts are cycle bills including charges to date. Paid
// and due columns are neither additional taxes nor original assessments.
async function assessments({ year, rows, fields, emit, link }) {
  if (number(fields('DEK_PROFILE')['Tax Year']) !== year) throw Error('Wrong tax summary')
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
    if (+y === year) tax.millage_rate = number(rows('DEK_PROF_C1')[0][5])
  }
  if (!cycles.size) throw Error('No annual tax rows')
  for (const [y, land, building, , total] of rows('VALUE_HISTORY_MAIN')) {
    const tax = entry(y)
    if (tax.property_market_value_amount !== undefined) throw Error('Ambiguous appraisal')
    tax.property_building_amount = number(building)
    if (land) tax.property_land_amount = number(land)
    if (total) tax.property_market_value_amount = number(total)
  }
  for (const [y, , , assessed] of rows('VALUE_HIST_ASMT')) {
    if (assessed) entry(y).property_assessed_value_amount = number(assessed)
  }
  for (const [y, tax] of totals) {
    const sources = []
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
async function currentExemption({ year, fields, emit, link }) {
  // Clayton Tax Commissioner, TCO-HB870-Town-Hall-Presentation-9.26.pdf,
  // exemption codes. No dollar amounts extrapolated from another tax year.
  const type = { H1: 'Homestead', H5: 'Wid/Vet/Dis' }[fields('DEK_PROF_C2_2').Exemptions]
  if (type) {
    await emit('tax_exemption', 'tax_exemption', { exemption_type: type, tax_year: year }, 'dek_profile')
    await link('tax_has_exemptions', 'tax_' + year, 'tax_exemption')
  }
}
export async function handler(ctx) {
  const c = await cards(ctx)
  await c.property()
  await c.file('dek_profile', 'Tax Commissioner summary')
  await assessments(c)
  await currentExemption(c)
  // The group has one direct authority edge. Retain all other current codes
  // via their source links. GOV credits repeat the taxing authority.
  const seen = new Set()
  for (const [i, [code, , title]] of c.rows('TAX_BY_AUTHORITY').entries()) {
    if (!code || !title || seen.has(code)) continue
    seen.add(code)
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
