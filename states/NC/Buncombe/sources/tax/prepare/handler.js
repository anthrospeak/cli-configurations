const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const validPin = (id) => typeof id === 'string' && /^(?!0{15})\d{10}(?:\d{5}|C[A-Z0-9]{4})$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Knls Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$|99999$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw Error('Incomplete or conflicting Buncombe situs')
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://tax.buncombenc.gov'
const parcelUrl = (id) => base + '/parcel/details/' + id
const billUrl = (row) => base + '/Bill/Details/' + row.bill
function amount(raw) {
  const val = clean(raw)
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(val)) throw Error('Invalid bill amount')
  return Number(val.replace(/[$,]/g, ''))
}
function parcel($, id) {
  const heading = clean($('.parcel-info h1').text())
  const match = /^([^,]+), ([A-Z '-]+) NC (28\d{3}(?:-\d{4})?)$/.exec(heading)
  if (
    !validPin(id) ||
    !match ||
    clean($('title').text()) !== heading + ' - BUNCOMBE COUNTY TAX LOOKUP' ||
    clean($('.parcel-info > p').first().text()) !== 'PIN: ' + id ||
    clean($('.badge.bg-success').first().text()) !== 'ACTIVE'
  )
    throw Error('Missing or conflicting active parcel')
  const site = address(match[1], match[2], match[3])
  if (id[10] === 'C' && !site.unit_identifier) throw Error('Missing condo unit')
  const street = match[1].replace(/ (?:#|APT |UNIT |SUITE |STE )\s*[A-Z0-9-]+$/, '')
  const rows = [],
    history = new Set()
  $('table tbody tr').each((_, tr) => {
    const a = $(tr).find('th a[href^="/Bill/Details/"]')
    const bill = clean(a.text())
    const code = /^\d{10}-(20\d\d)-\1-\d{4}-\d{2}$/.exec(bill)
    const cells = $(tr)
      .find('th div')
      .toArray()
      .map((x) => clean($(x).text()))
    if (
      !code ||
      a.attr('href') !== '/Bill/Details/' + bill ||
      history.has(bill) ||
      !/^PIN: /.test(cells[1]) ||
      !validPin(cells[1].slice(5))
    )
      throw Error('Unidentified or duplicate bill')
    history.add(bill)
    // History may include predecessor PINs on different streets.
    if (cells[1] !== 'PIN: ' + id) return
    const description = cells[2]?.replace(/ , UNIT /, ' UNIT ')
    const validSite = site.unit_identifier
      ? description === 'DESCRIPTION: ' + street + ' UNIT ' + site.unit_identifier
      : description?.startsWith('DESCRIPTION: ' + street + ' LAND ')
    if (!validSite || rows.some((r) => r.year === Number(code[1])))
      throw Error('Missing, ambiguous or conflicting bill on parcel ' + bill)
    rows.push({
      bill,
      year: Number(code[1]),
      value: amount($(tr).find('td').first().text()),
      owner: cells[0].replace(/^OWNER NAME\(S\): /, ''),
      description: cells[2].slice(13),
      street,
      unit: site.unit_identifier,
    })
  })
  if (
    !rows.length ||
    new Set(
      $('a[href^="/Bill/Details/"]')
        .toArray()
        .map((x) => $(x).attr('href')),
    ).size !== history.size
  )
    throw Error('Incomplete billing history')
  rows.sort((a, b) => b.year - a.year)
  return { rows, site }
}
function billDetail($, id, row) {
  const fields = {}
  $('.bill-detail tbody tr').each((_, tr) => {
    const k = clean($(tr).find('th').text())
    if (Object.hasOwn(fields, k)) throw Error('Duplicate bill field')
    fields[k] = clean($(tr).find('td').text())
  })
  const physical = fields['PHYSICAL LOCATION'] || ''
  const acceptable = row.unit
    ? [row.street + ' UNIT ' + row.unit, row.street.replace(/^([^ ]+) /, '$1 ' + row.unit + ' ')]
    : [row.street]
  if (
    clean($('title').text()) !== 'BILL #' + row.bill + ' - BUNCOMBE COUNTY TAX LOOKUP' ||
    clean($('.pay-bill h2').text()) !== 'BILL #' + row.bill ||
    clean($('.bill-detail h2').text()) !== 'PARCEL INFORMATION: ' + id ||
    $('.breadcrumb a[href^="/Parcel/Details/"]').attr('href') !== '/Parcel/Details/' + id ||
    fields['BILL TYPE'] !== 'REAL PROPERTY' ||
    fields['LEVY YEAR'] !== String(row.year) ||
    !acceptable.some((x) => physical === x || physical.startsWith(x + ' ')) ||
    (!row.unit && / (?:UNIT|APT|STE|SUITE|#)\s*/.test(physical)) ||
    clean($('.pay-bill .fw-bold > div').first().text()) !== row.description ||
    amount(fields['TOTAL VALUE:']) !== row.value ||
    !/^\$/.test(fields['PERSONAL VALUE:'])
  )
    throw Error('Conflicting parcel, situs or assessment for ' + row.bill)
  const personal = amount(fields['PERSONAL VALUE:'])
  const real = amount(fields['REAL VALUE:']),
    exemption = amount(fields['EXEMPT VALUE:']),
    deferred = amount(fields['DEFERRED VALUE:'])
  if (real + personal - exemption - deferred !== row.value) throw Error('Unreconciled assessment')
  const charges = $('.transactions tbody tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .find('td')
        .toArray()
        .map((x) => clean($(x).text())),
    )
  const bills = charges.filter((x) => x[0] === 'BILL')
  const tax = {
    tax_year: row.year,
    property_assessed_value_amount: real,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // A mixed bill (e.g. realty plus boat) has no separate realty levy.
  if (!personal) {
    tax.property_exemption_amount = exemption
    tax.property_taxable_value_amount = row.value
  }
  if (
    !personal &&
    bills.length === 1 &&
    charges.every((x) => ['BILL', 'PAYMENT'].includes(x[0])) &&
    clean($('.transactions thead th').eq(3).text()) === 'TAX'
  )
    tax.yearly_tax_amount = amount(bills[0][3])
  return tax
}
function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Array.isArray(input) ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !validPin(input.parcel_id)
  )
    throw Error('Expected only a 15-character Buncombe parcel_id')
  return input.parcel_id
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  async function page(url, name) {
    let response
    for (let attempt = 0; attempt < 2; attempt++) {
      // Only an explicit transient HTTP status permits a second request.
      response = await tools.http.get(url)
      if (![502, 503, 504].includes(response.status)) break
    }
    if (response.status !== 200) throw Error('Tax Lookup HTTP ' + response.status)
    await tools.capture.save(name, response)
    return tools.cheerio.load(response.text())
  }
  const { rows } = parcel(await page(parcelUrl(id), 'parcel'), id)
  for (let i = 0; i < rows.length; i += 2) {
    const batch = rows.slice(i, i + 2)
    const details = await Promise.all(batch.map((r) => page(billUrl(r), 'bill' + r.year)))
    batch.forEach((r, j) => billDetail(details[j], id, r))
  }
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
