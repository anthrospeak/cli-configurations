import * as cheerio from 'cheerio'

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const cell = ($, key) => clean($('[id$="_View_' + key + '"]').text())
const fields = ($, row) =>
  $(row)
    .children('td')
    .toArray()
    .map((e) => clean($(e).text()))
const rows = ($, id) =>
  $('[id$="_View_' + id + '"] tr')
    .toArray()
    .map((r) => fields($, r))
    .filter((r) => r.length)

function street(line, city, zip, plus = null) {
  if (!/^[A-Z][A-Z '-]*$/.test(upper(city)) || !/^(?!00000|99999)\d{5}$/.test(zip) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|TBD|NULL|VACANT|UNNAMED|REDACTED|NOT AVAILABLE|UNDETERMINED|UNDEVELOPED|PLACEHOLDER|P\.?O\.? BOX|N\/A)\b/i.test(line + ' ' + city))
    throw invalidSourceRecord;
  const tokens = upper(line).replace(/ #\s*(\w+)$/, ' UNIT $1').split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg Spur'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix) tokens.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (unit && !/^[A-Z0-9-]+$/.test(unit)) || !tokens.length || !/[A-Z]/.test(tokens.join('')) ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|SUITE|BLDG|LOT|AND)$|[#;,/&]/.test(t))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Williamson',
    city_name: upper(city),
    postal_code: zip,
    plus_four_postal_code: plus,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: from + '_has_' + to })
  const requests = {}
  for (const { name, request } of input.captures.captures) {
    const source = 'source_http_request_' + name.replace(/-/g, '_')
    requests[name] = request
    await writeJson(source, request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function emit(type, name, data, source = 'card') {
    await writeJson(name, data)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source.replace(/-/g, '_'),
    )
    return name
  }
  if (input.captures.captures.length !== 1 || requests.card?.method !== 'GET')
    throw invalidSourceRecord;
  const html = await readCapture('card')
  const $ = cheerio.load(html)
  const id = cell($, 'tdPropertyID')
  const text = upper(cell($, 'tdPropertyAddress'))
  if (!/^R\d+$/.test(id) || requests.card.url !== 'https://tax.wilcotx.gov/Property-Detail/PropertyQuickRefID/' + id ||
      $('[id$="_View_tdPropertyID"]').length !== 1 || $('[id$="_View_tdPropertyAddress"]').length !== 1 ||
      cell($, 'tdGIPropertyStatus') !== 'Active' ||
      !cell($, 'tdGIAccount') || !text)
    throw invalidSourceRecord;
  // The item description repeats the same record's parcel and situs.
  const descriptions = [...html.matchAll(/ItemDescription"\]\s*=\s*"([^"]+)"\s*\+\s*" - "\s*\+\s*"([^"]+)"/g)]
  if (!descriptions.length || descriptions.some(m => m[1] !== id || upper(m[2]) !== text))
    throw invalidSourceRecord;
  // Collector situs has no separators. Require a single street boundary and
  // retain any directional and unit before the published locality and ZIP.
  const site = text.match(/^(.+? (?:DR|LN|CT|ST|AVE|BLVD|CV|CIR|PL|PKWY|TER|WAY|RD|LOOP|PATH|TRL|PASS|BND|PT|RUN|XING|HWY|SQ|GRV|PARK|RDG|SPUR)(?: (?:N|S|E|W|NW|NE|SE|SW))?(?: (?:APT |UNIT |STE |#)\w+)?) ([A-Z][A-Z '-]+) (\d{5})(?:-(\d{4}))?$/)
  if (!site || /\b(?:APT|UNIT|STE|BLDG|SUITE|TX|DR|LN|CT|ST|AVE|BLVD|CV|CIR|PL|PKWY|TER|WAY|RD|LOOP|PATH|TRL)\b/.test(site[2]))
    throw invalidSourceRecord;
  const address = street(site[1], site[2], site[3], site[4])
  await emit('normalized_address', 'normalized_address', address)
  const legal = cell($, 'tdGILegalDescription')
  if (/\b(?:LOTS|BLOCKS)\b/i.test(legal)) throw Error('Multiple legal lots or blocks')
  const lot = upper(legal).match(/\bLOT\s+([\w-]+)/)?.[1] ?? null
  const block = upper(legal).match(/\bBLOCK\s+([\w-]+)/)?.[1] ?? null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (cell($, 'tdGIPropertyType') === 'Residential') property.property_usage_type = 'Residential'
  if (/^S\d+ - /i.test(legal)) property.subdivision = legal.split(',')[0].replace(/^S\d+ - /i, '')
  const main = $('.segmentTableColumn2.table-responsive-cell')
    .toArray()
    .filter((e) => clean($(e).text()) === 'Main Area')
  if (main.length === 1) {
    const year = fields($, $(main[0]).parent())[2]
    if (/^\d{4}$/.test(year)) property.property_structure_built_year = Number(year)
    property.build_status = 'Improved'
  }
  await emit('property', 'property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const location = { lot, block, range: null, section: null, township: null }
  await emit('location', 'location', location)
  await link('property_has_location', 'property', 'location')
  function amount(text) {
    const value = clean(text).replace(/[$,]/g, '')
    return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
  }
  const years = new Map()
  function annual(year) {
    if (!/^\d{4}$/.test(year)) throw invalidSourceRecord;
    if (!years.has(year))
      years.set(year, {
        tax_year: Number(year),
        property_building_amount: null,
        period_start_date: null,
        period_end_date: null,
        monthly_tax_amount: null,
      })
    return years.get(year)
  }
  function assign(tax, key, value) {
    if (value == null) return
    if (tax[key] != null && tax[key] !== value) throw invalidSourceRecord;
    tax[key] = value
  }
  function values(table) {
    for (const row of rows(table, 'tblValueHistoryDataRP')) {
      if (!row.slice(1).some((v) => amount(v) != null)) continue
      if (row.length !== 12) throw invalidSourceRecord;
      const tax = annual(row[0])
      for (const [column, field] of [
        [1, 'property_building_amount'],
        [2, 'property_land_amount'],
        [3, 'property_market_value_amount'],
        [5, 'agricultural_valuation_amount'],
        [9, 'homestead_cap_loss_amount'],
        [11, 'property_assessed_value_amount'],
      ]) {
        const value = amount(row[column])
        if (value != null) assign(tax, field, Math.abs(value))
      }
    }
    const current = cell(table, 'tdVITitle').slice(0, 4)
    for (const [label, field] of [
      ['TotalImprovementMV', 'property_building_amount'],
      ['TotalLandMV', 'property_land_amount'],
      ['TotalMV', 'property_market_value_amount'],
      ['AgUse', 'agricultural_valuation_amount'],
      ['HomesteadCapLoss', 'homestead_cap_loss_amount'],
      ['TotalAssessedValueRP', 'property_assessed_value_amount'],
    ]) {
      const value = amount(cell(table, 'tdVI' + label))
      if (value != null) assign(annual(current), field, Math.abs(value))
    }
    return current
  }
  const current = values($)
  // Sum the original levy for each bill year in cents, excluding penalty,
  // interest, fees, credits, payments and remaining balances.
  const bills = $('[id$="_View_divBillDetails"] table[id^="tblBills"]').toArray()
  if (!bills.length) throw Error('Missing tax bills')
  const seen = new Set()
  for (const table of bills) {
    const year = clean($(table).prev('table').find('.sectionHeader').text())
    const details = $(table).find('tr.taxingUnitBillDetails')
    const levies = details
      .find('.segmentDetailFieldLabel')
      .toArray()
      .filter((e) => clean($(e).text()) === 'Levy')
    if (!levies.length || levies.length !== $(table).find('.summaryRow').length || seen.has(year))
      throw invalidSourceRecord;
    seen.add(year)
    let cents = 0
    for (const label of levies) {
      const levy = amount($(label).next().text())
      if (levy == null) throw Error('Unreadable levy')
      cents += Math.round(levy * 100)
    }
    annual(year).yearly_tax_amount = cents / 100
  }
  const units = $('#tblEntitiesAndExemptionsData tr')
    .toArray()
    .map((row) => fields($, row))
    .filter((row) => row.length)
  const tax = annual(current)
  const codes = {
    GWI: ['County', 'county'],
    J01: ['Community College District', 'college'],
    J02: [null, 'college'],
    RFM: ['County'],
  }
  let county
  const bases = []
  const special = []
  const taxLinks = []
  for (const row of units) {
    const part = row[0].match(/^([A-Z0-9]+)\s*-\s*(.+)$/)
    if (row[0] === 'TOTALS') continue
    if (!part || row.length !== 6) throw invalidSourceRecord;
    const [, code, name] = part
    const [category, key] =
      codes[code] ??
      (/ ISD$/i.test(name)
        ? ['Independent School District', 'school']
        : /^City of /i.test(name)
          ? ['Municipal', 'city']
          : /^W/.test(code)
            ? ['Water District']
            : /^M/.test(code)
              ? ['Utility District']
              : ['Special District'])
    const authority = await emit(
      'tax_authority',
      'tax_authority_' + code.toLowerCase(),
      {
        authority_account_identifier: code,
        authority_name: name,
        authority_category: category,
      },
      'card',
    )
    if (code === 'GWI') county = authority
    const base = amount(row[3])
    if (key) assign(tax, key + '_taxable_value_amount', base)
    if (!key && code !== 'RFM') special.push(base)
    bases.push(base)
    // Districts use different bases and rates. Keep each row separate,
    // leaving the type unset where the source combines several exemptions.
    const exemption = {
      tax_year: Number(current),
      exemption_type: { HS: 'Homestead', DV: 'Wid/Vet/Dis', OA: 'Senior' }[row[1]] ?? null,
    }
    assign(exemption, 'exemption_value', amount(row[2]))
    assign(exemption, 'taxable_value_amount', base)
    assign(exemption, 'tax_rate', amount(row[4]))
    const detail = await emit('tax_exemption', 'tax_exemption_' + code.toLowerCase(), exemption, 'card')
    if (code === 'GWI') taxLinks.push(['tax_has_exemptions', detail])
  }
  if (bases.length && bases.every((x) => x != null && x === bases[0]))
    tax.property_taxable_value_amount = bases[0]
  if (special.length && special.every((x) => x != null && x === special[0]))
    tax.special_district_taxable_value_amount = special[0]
  if (!county || units.filter(r => r[0] === 'TOTALS').length !== 1)
    throw invalidSourceRecord;
  const total = units.find((r) => r[0] === 'TOTALS')
  const rate = total?.map(amount).find((v) => v != null)
  const rates = units.filter(r => r[0] !== 'TOTALS').map(r => amount(r[4]))
  if (rate == null || rates.some(r => r == null) || Math.abs(rates.reduce((a, b) => a + b, 0) - rate) > 0.000001)
    throw Error('Conflicting tax rates')
  tax.millage_rate = Number((rate * 10).toFixed(7))
  const file = await emit(
    'file',
    'file',
    { name: 'Williamson County annual tax bills', original_url: requests.card.url },
    'card',
  )
  await link('property_has_file', 'property', file)
  for (const [year, record] of years) {
    const name = await emit('tax', 'tax_' + year, record, 'card')
    await link('property_has_tax', 'property', name)
    if (year === current) for (const [type, target] of taxLinks) await link(type, name, target)
    await link('tax_has_file', name, file)
    if (year === current && county) {
      await link('tax_has_authority', name, county)
      await link('property_has_tax_authority', 'property', county)
    }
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
