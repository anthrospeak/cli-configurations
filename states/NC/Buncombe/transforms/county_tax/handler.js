import * as cheerio from 'cheerio'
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const site = address(match[1], match[2], match[3])
  if (id[10] === 'C' && !site.unit_identifier) throw invalidSourceRecord;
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
      throw invalidSourceRecord;
    history.add(bill)
    // History may include predecessor PINs on different streets.
    if (cells[1] !== 'PIN: ' + id) return
    const description = cells[2]?.replace(/ , UNIT /, ' UNIT ')
    const validSite = site.unit_identifier
      ? description === 'DESCRIPTION: ' + street + ' UNIT ' + site.unit_identifier
      : description?.startsWith('DESCRIPTION: ' + street + ' LAND ')
    if (!validSite || rows.some((r) => r.year === Number(code[1])))
      throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const personal = amount(fields['PERSONAL VALUE:'])
  const real = amount(fields['REAL VALUE:']),
    exemption = amount(fields['EXEMPT VALUE:']),
    deferred = amount(fields['DEFERRED VALUE:'])
  if (real + personal - exemption - deferred !== row.value) throw invalidSourceRecord;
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
    charges.every((x) => ['BILL', 'PAYMENT'].includes(x[0]) || (x[0] === 'REFUND' && x[3] === '$0.00')) &&
    clean($('.transactions thead th').eq(3).text()) === 'TAX'
  )
    tax.yearly_tax_amount = amount(bills[0][3])
  return tax
}
async function output({ input, writeJson, writeRelationship }, primary) {
  const requests = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (n) => 'source_http_request_' + n
  for (const { name, request } of input.captures.captures) {
    if (!input.capture_documents[name] || requests[name] || request.method !== 'GET')
      throw Error('Invalid or duplicate source capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  return { link, requests, put, key }
}
async function ownership(names, surnameFirst, put, link) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let seq = 0
  for (const name of new Set(names.map(clean))) {
    if (!name || missing.test(name)) continue
    if (/\b(?:INC|LLC|LP|LLP|CORP|ASSOCIATION|COMPANY|LTD)\.?$/.test(name)) {
      const id = await put('company', { name, sunbiz_document_number: null }, 'company_' + ++seq)
      await link('company_has_property', id, 'property')
      continue
    }
    if (
      /\b(?:ET AL|ESTATE|TRUST|TRUSTEE|HEIRS|JR|SR|III|II|IV|AND|LLC|INC|ASSOC|CO|BANK|COUNTY|CHURCH|CITY|FAMILY|HOLDINGS|PROPERTIES)\b/.test(
        name,
      )
    )
      continue
    const m = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
    if (!m) continue
    const id = await put(
      'person',
      {
        first_name: title(surnameFirst ? m[2] : m[1]),
        last_name: title(surnameFirst ? m[1] : m[3] || m[2]),
        middle_name: m[3] ? title(surnameFirst ? m[3] : m[2]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + ++seq,
    )
    await link('person_has_property', id, 'property')
  }
}
async function mapPreparedRecord(helpers) {
  const { input, readCapture } = helpers
  const { link, put, requests, key } = await output(helpers, 'parcel')
  const id = requests.parcel?.url.split('/').pop()
  if (
    !validPin(id) ||
    requests.parcel.url !== parcelUrl(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id) ||
    Object.values(requests).some((r) => Object.keys(r.multiValueQueryString || {}).length)
  )
    throw invalidSourceRecord;
  const { rows, site } = parcel(cheerio.load(await readCapture('parcel')), id)
  if (Object.keys(requests).length !== rows.length + 1) throw invalidSourceRecord;
  const improved = rows[0].description === rows[0].street + ' LAND & STRUCTURES'
  await put('property', {
    parcel_identifier: id,
    property_type: site.unit_identifier ? 'Unit' : improved ? 'Building' : 'LandParcel',
    property_legal_description_text: null,
    ...(improved ? { build_status: 'Improved' } : {}),
  })
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', { lot: null, block: null, township: null, section: null, range: null })
  await link('property_has_location', 'property', 'location')

  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await ownership(rows[0].owner.split(', '), false, put, link)
  for (const row of rows) {
    const source = 'bill' + row.year
    if (requests[source]?.url !== billUrl(row)) throw invalidSourceRecord;
    const tax = billDetail(cheerio.load(await readCapture(source)), id, row)
    const name = await put('tax', tax, 'tax_' + row.year, source)
    await link('tax_has_source_http_request', name, key('parcel'))
    await link('property_has_tax', 'property', name)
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
