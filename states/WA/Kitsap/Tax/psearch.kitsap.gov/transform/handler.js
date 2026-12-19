import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?:\d{6}-\d|\d{4}-\d{3})-\d{3}-\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw Error('Invalid Kitsap parcel')
  return id
}
function site(street, city, zip, sub) {
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^98\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw Error('Missing or ambiguous Kitsap site')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Kitsap',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
const pages = {
  valuetaxhistory: 'Value & Tax History',
  taxassessments: 'Tax, Levy & Assessments',
  landlocation: 'Land & Location',
}
const base = 'https://psearch.kitsap.gov/pdetails/Details'
function pageRecord($, page, id, previous) {
  validId(id)
  const header = $('main .panel-primary'),
    label = clean(header.find('.panel-heading h3').text())
  const parcel = clean(header.find('.panel-body > h4').text())
  const account = clean(header.find('.panel-body > p.hidden').text())
  const address = header.find('address small')
  if (
    header.length !== 1 ||
    label !== pages[page] ||
    parcel !== 'Parcel #: ' + id ||
    !/^\d+$/.test(account) ||
    address.length !== 1 ||
    $('main address').length !== 1 ||
    address.find('br').length !== 1
  )
    throw Error('Unexpected parcel, page or missing site')
  const [line, place] = address
    .html()
    .split(/<br\s*\/?>/i)
    .map(clean)
  const region = /^([A-Z .'-]+), WA (98\d{3}(?:-\d{4})?)$/.exec(place)
  if (!region) throw Error('Missing situs city, state or ZIP')
  const record = { id, account, address: site(line, region[1], region[2]) }
  if (previous && JSON.stringify(previous) !== JSON.stringify(record))
    throw Error('Inconsistent parcel details')
  return record
}
function cells($, tr) {
  return $(tr)
    .children('td,th')
    .toArray()
    .map((td) => clean($(td).text()))
}
function number(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw))
    throw Error('Invalid numeric field ' + raw)
  const n = Number(raw.replace(/[$,]/g, ''))
  if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER)
    throw Error('Invalid amount')
  return n
}
export async function handler({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const sources = Object.keys(pages),
    docs = {},
    captures = input.captures.captures
  if (captures.length !== sources.length)
    throw Error('Unexpected capture count')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data, key = type, refs = sources) {
    await writeJson(key, data)
    for (const name of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + name,
      )
  }
  async function attach(type, data, key = type, refs = sources) {
    await emit(type, data, key, refs)
    await link('property_has_' + type, 'property', key)
  }
  let record
  for (const page of sources) {
    const req = captures.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== base ||
      req.method !== 'GET' ||
      Object.keys(q || {})
        .sort()
        .join() !== 'page,parcel' ||
      !Array.isArray(q.parcel) ||
      q.parcel.length !== 1 ||
      JSON.stringify(q.page) !== JSON.stringify([page])
    )
      throw Error('Unexpected parcel request')
    const $ = (docs[page] = cheerio.load(await readCapture(page)))
    record = pageRecord($, page, q.parcel[0], record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
  }
  const { id, address } = record
  if (
    input.captures.sourceUrl !==
    base + '?parcel=' + id + '&page=' + sources[0]
  )
    throw Error('Wrong parcel source URL')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const land = docs.landlocation
  function fields($, rows) {
    const result = Object.create(null)
    for (const tr of rows.toArray()) {
      const pair = cells($, tr)
      if (pair.length !== 2 || !pair[0] || pair[0] in result)
        throw Error('Ambiguous parcel field ' + pair[0])
      result[pair[0]] = pair[1]
    }
    return result
  }
  const info = fields(
    land,
    land('main table tr').filter(
      (_, tr) =>
        land(tr).children('td').length === 2 &&
        land(tr).find('td:first-child strong').length > 0,
    ),
  )
  const plss = /^SEC (\d+), TWP (\d+), RNG (\d+[EW])\b/.exec(
    info['Sec-Twn-Rng-Qtr'],
  )
  const coords = /^(\d+\.\d+), (-\d+\.\d+)$/.exec(info['Latitude, Longitude'])
  if (
    !plss ||
    !coords ||
    !(
      +coords[1] > 47 &&
      +coords[1] < 48 &&
      +coords[2] > -123.5 &&
      +coords[2] < -122
    )
  )
    throw Error('Missing or conflicting land location')
  const location = {
    section: plss[1],
    township: plss[2],
    range: plss[3],
    latitude: +coords[1],
    longitude: +coords[2],
    lot: info.Lot || null,
    block: info.Block || null,
  }
  if (info.Zoning && !/^(?:N\/A|UNKNOWN|NONE)$/i.test(info.Zoning))
    property.zoning = info.Zoning
  if (/^(?:111|119) - /.test(info['Property Use']))
    property.property_usage_type = 'Residential'
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  for (const name of sources)
    await attach(
      'file',
      {
        name: 'Kitsap County ' + pages[name] + ' ' + id,
        original_url: base + '?parcel=' + id + '&page=' + name,
      },
      'file_' + name,
      [name],
    )
  // Preserve published land references without requesting external pages.
  for (const [i, a] of land('main a.btn-primary[href]').toArray().entries()) {
    const href = land(a).attr('href'),
      label = clean(land(a).text())
    const plat = href.startsWith('https://psearch.kitsap.gov/PlatsSearch/')
    if (
      plat &&
      href !==
        'https://psearch.kitsap.gov/PlatsSearch/?SearchString=' +
          id.split('-')[0]
    )
      throw Error('Conflicting plat reference')
    if (
      plat ||
      /^https:\/\/www\.kitsap\.gov\/dcd\/Pages\/[A-Za-z0-9_%.-]+\.aspx$/i.test(
        href,
      )
    )
      await attach(
        'file',
        { name: label, original_url: href },
        'file_land_' + i,
        ['landlocation'],
      )
  }
  await attach('location', location, 'location', ['landlocation'])
  const $ = docs.valuetaxhistory,
    table = $('main table'),
    years = new Map()
  if (
    table.length !== 1 ||
    cells($, table.find('thead tr')).join('|') !==
      'Tax Year|Land|Bldgs, etc.|Market Value|Taxable Value|Exemption|Tax|Tax Without Exemption|FFP|SSWM|Nox Weed|Other|Total Billed'
  )
    throw Error('Unexpected value history')
  for (const tr of table.find('tbody tr').toArray()) {
    const row = cells($, tr)
    const [year, land, bldg, market, taxable, exemption, tax] = row
    if (
      row.length !== 13 ||
      !/^20\d\d$/.test(year) ||
      years.has(year) ||
      number(land) + number(bldg) !== number(market)
    )
      throw Error('Inconsistent assessment year or market total')
    const item = {
      tax_year: Number(year),
      property_land_amount: number(land),
      property_building_amount: number(bldg),
      property_market_value_amount: number(market),
      property_taxable_value_amount: number(taxable),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (tax !== 'TBD') {
      item.yearly_tax_amount = number(tax)
      const billed = row
        .slice(8, 12)
        .reduce((sum, x) => sum + number(x), item.yearly_tax_amount)
      if (Math.abs(billed - number(row[12])) > 0.005)
        throw Error('Conflicting bill')
    }
    years.set(year, { item, exemption, refs: ['valuetaxhistory'] })
  }
  if (!years.size) throw Error('Empty value history')
  const levy = docs.taxassessments
  for (const button of levy('main button[id^=dropdownMenu]').toArray()) {
    const year = clean(levy(button).text()).split(' ')[0],
      entry = years.get(year)
    const panel = levy(button).closest('table'),
      detail = panel.next('table')
    const taxable = panel
      .find('tr')
      .toArray()
      .map((r) => cells(levy, r))
      .find((r) => r[0] === 'Taxable Value')
    const totals = cells(levy, detail.find('tfoot tr'))
    if (
      !entry ||
      entry.refs.length > 1 ||
      !taxable ||
      number(taxable[1]) !== entry.item.property_taxable_value_amount ||
      totals[0] !== 'TOTAL PROPERTY TAX' ||
      totals.length !== 4
    )
      throw Error('Conflicting levy year or taxable value')
    // Levy breakdown rounds individual levies. Use the history Tax column for the billed tax.
    if (
      !Number.isFinite(entry.item.yearly_tax_amount) ||
      Math.abs(number(totals[3]) - entry.item.yearly_tax_amount) > 0.010001
    )
      throw Error('Conflicting property tax beyond cent rounding')
    entry.item.millage_rate = number(totals[2])
    entry.refs.push('taxassessments')
  }
  if (!levy('main #dropdownMenu1').length) throw Error('Missing levy table')
  for (const [year, { item, refs, exemption }] of years) {
    const key = 'tax_' + year
    await attach('tax', item, key, refs)
    for (const name of refs) await link('tax_has_file', key, 'file_' + name)
    if (/^senior/i.test(exemption)) {
      await emit(
        'tax_exemption',
        {
          tax_year: Number(year),
          exemption_type: 'Senior',
          taxable_value_amount: item.property_taxable_value_amount,
        },
        'tax_exemption_' + year,
        ['valuetaxhistory'],
      )
      await link('tax_has_exemptions', key, 'tax_exemption_' + year)
    }
  }
}
