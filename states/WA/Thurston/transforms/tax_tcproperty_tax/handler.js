import * as cheerio from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const pages = ['basic', 'value', 'account']
const origin = 'https://tcproperty.co.thurston.wa.us'
function request(page, id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{11}$/.test(id))
    throw invalidSourceRecord;
  if (page === 'account')
    return {
      method: 'GET',
      url: origin + '/ascendweb/parcelinfopaytaxes.aspx',
      multiValueQueryString: { parcel_number: [id] },
    }
  return {
    method: 'GET',
    url: origin + '/propsql/' + page + '.asp',
    multiValueQueryString:
      page === 'basic_p' ? { pn: [id] } : { fe: ['PR'], pn: [id] },
  }
}
function href(page, id) {
  const req = request(page, id)
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + v)
      .join('&')
  )
}
const text = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function rows($, scope = 'tr') {
  return $(scope)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('th,td')
        .toArray()
        .map((c) => text($(c).text())),
    )
}
function single(values, label) {
  if (values.length !== 1 || !values[0])
    throw Error('Missing or ambiguous ' + label)
  return values[0]
}
function field(table, label) {
  return single(
    table.filter((r) => r[0] === label).map((r) => r[1]),
    label,
  )
}
function parsePage($, page, id, previous) {
  const table = rows($)
  const record = previous || { id, docs: {} }
  if (page === 'basic_p') {
    if (
      single(
        table.filter((r) => /^Parcel Number:/.test(r[0])).map((r) => r[0]),
        'card',
      ) !==
        'Parcel Number: ' + id ||
      clean(field(table, 'Situs Address:')) !== record.street
    )
      throw invalidSourceRecord;
  } else if (page === 'account') {
    const get = (k) =>
      single(
        $('#MainContent_m' + k)
          .toArray()
          .map((e) => text($(e).text())),
        k,
      )
    const m = /^(.+?)\s*,\s*([^,]+), WA (98\d{3}(?:-\d{4})?)$/.exec(
      get('SitusAddress'),
    )
    if (
      get('ParcelNumber') !== id ||
      !m ||
      clean(m[1]) !== record.street ||
      clean(m[2]) !== record.site.city_name
    )
      throw invalidSourceRecord;
    record.site = address(m[1], null, m[2], m[3])
  } else {
    const header = single(
      $('b')
        .toArray()
        .map((e) => text($(e).text()))
        .filter((t) => /^Property:/.test(t)),
      'property number',
    )
    if (
      header !== 'Property: ' + id ||
      !$('th')
        .toArray()
        .some((e) => clean($(e).text()) === page.toUpperCase() + ' INFORMATION')
    )
      throw invalidSourceRecord;
    if (page === 'basic') {
      const line = /^([^,]+),\s*([^,]+)$/.exec(field(table, 'Situs Address:'))
      if (!line) throw Error('Missing or ambiguous property street')
      record.street = clean(line[1])
      record.site = address(line[1], null, line[2], null)
      const links = $('a[href]')
        .toArray()
        .map((a) => $(a).attr('href'))
      for (const tab of pages.slice(1)) {
        const expected = href(tab, id)
        if (
          !links.includes(expected) &&
          !links.includes(expected.replace(origin + '/propsql/', ''))
        )
          throw Error('Missing parcel tab ' + tab)
      }
    }
  }
  record.docs[page] = $
  return record
}

const labels = {
  basic: 'property',
  value: 'market values',
  account: 'property account summary',
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'basic')?.request
    ?.multiValueQueryString?.pn?.[0]
  if (
    caps.length !== pages.length ||
    input.captures.sourceUrl !== href('basic', id)
  )
    throw invalidSourceRecord;
  const edges = []
  const link = (type, from, to) =>
    edges.push({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type, refs = ['basic']) {
    await writeJson(key, value)
    for (const page of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + page,
      )
    return key
  }
  async function attach(type, value, key, refs) {
    await emit(type, value, key, refs)
    await link('property_has_' + type, 'property', key || type)
  }
  let record
  for (const page of pages) {
    const req = caps.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString,
      want = request(page, id)
    if (
      req?.method !== 'GET' ||
      req.url !== want.url ||
      !q ||
      Object.keys(q).length !==
        Object.keys(want.multiValueQueryString).length ||
      Object.keys(want.multiValueQueryString).some(
        (k) =>
          JSON.stringify(q[k]) !==
          JSON.stringify(want.multiValueQueryString[k]),
      )
    )
      throw Error('Conflicting A+ request')
    record = parsePage(cheerio.load(await readCapture(page)), page, id, record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
    await attach(
      'file',
      {
        name: 'Thurston County ' + labels[page] + ' ' + id,
        original_url: href(page, id),
      },
      'file_' + page,
      [page],
    )
  }
  const { site, docs } = record
  const basic = rows(docs.basic)
  const use = field(basic, 'Use Code:')
  const property = {
    parcel_identifier: id,
    property_type: use === '11 Single Unit' ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: field(basic, 'Abbreviated Legal:'),
  }
  if (field(basic, 'Property Type:') === 'RES')
    property.property_usage_type = 'Residential'
  if (field(basic, 'Property Type:') === 'MOB') {
    property.property_type = 'MobileHome'
    property.property_usage_type = 'Residential'
  }
  const legal = property.property_legal_description_text
  const plat = /\bPlat (.+?) (?:BLK|LT) /.exec(legal)
  if (plat) property.subdivision = plat[1]
  const units = basic.find((r) => r[0] === 'Total Living Units:')?.[1]
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  const survey = /^(\d\d?) (\d+[NS]?) (\d+[WE])$/.exec(
    field(basic, 'Sect/Town/Range:'),
  )
  if (survey)
    await attach('location', {
      section: survey[1],
      township: survey[2],
      range: survey[3],
      block: /\bBLK ([A-Z0-9]+) LT /.exec(legal)?.[1] || null,
      lot: /\bLT ([A-Z0-9]+) Document /.exec(legal)?.[1] || null,
    })
  await emit(
    'normalized_address',
    site,
    'normalized_address',
    pages.filter((p) => ['basic', 'basic_p', 'account'].includes(p)),
  )
  await link('property_has_address', 'property', 'normalized_address')

  function money(s) {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
      throw Error('Invalid amount ' + s)
    const n = Number(s.replace(/[$,]/g, ''))
    if (!Number.isFinite(n)) throw Error('Invalid amount')
    return n
  }

  function matrix(table, label, n) {
    const row = single(
      table.filter((r) => r[0] === label),
      label,
    ).slice(1)
    if (!row.length || (n && row.length !== n)) throw invalidSourceRecord;
    return row
  }
  const valuePage = docs.value ? 'value' : 'basic_p'
  const vals = rows(docs[valuePage])
  const years = matrix(vals, 'Tax Year'),
    taxes = new Map()
  const columnsByName = [
    'Assessment Year',
    'Market Value Land',
    'Market Value Buildings',
    'Market Value Total',
  ].map((k) => matrix(vals, k, years.length))
  for (const [i, y] of years.entries()) {
    const [assess, land, building, total] = columnsByName.map((c) => c[i])
    if (
      !/^20\d\d$/.test(y) ||
      Number(assess) !== Number(y) - 1 ||
      taxes.has(y) ||
      money(land) + money(building) !== money(total)
    )
      throw invalidSourceRecord;
    taxes.set(y, {
      tax_year: Number(y),
      property_land_amount: money(land),
      property_building_amount: money(building),
      property_market_value_amount: money(total),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    })
  }

  const account = docs.account
  const grid = (k) => rows(account, '#MainContent_m' + k + ' tr')
  const values = grid('PropertyValues')
  const headings = matrix(values, 'Value Type')
  const fields = {
    'Taxable Value Regular': 'property_taxable_value_amount',
    'Exemption Amount Regular': 'property_exemption_amount',
    'Assessed Value': 'property_assessed_value_amount',
    'Market Total': 'property_market_value_amount',
    'Market Land': 'property_land_amount',
    'Market Improvement': 'property_building_amount',
  }
  const reported = new Set()
  for (const [i, h] of headings.entries()) {
    const y = /^Tax Year (20\d\d)$/.exec(h)?.[1]
    if (!y || reported.has(y)) throw Error('Unexpected tax column')
    reported.add(y)
    const row = taxes.get(y)
    for (const [label, field] of Object.entries(fields)) {
      const value = money(matrix(values, label, headings.length)[i])
      // Ascend pads the five-year display with zeroes before the first assessment.
      if (!row && value === 0) continue
      if (!row || (row[field] != null && row[field] !== value))
        throw invalidSourceRecord;
      row[field] = value
    }
    if (
      row &&
      row.property_taxable_value_amount + row.property_exemption_amount >
        row.property_assessed_value_amount
    )
      throw invalidSourceRecord;
  }
  const year = account('#MainContent_mDifferentYear').attr('value')
  if (
    !taxes.has(year) ||
    !reported.has(year) ||
    !text(account('#MainContent_mDate').text()).endsWith('/' + year) ||
    !headings[0].endsWith(year)
  )
    throw invalidSourceRecord;
  const distribution = grid('CurrentTaxesDistribution')
  const total = single(
    distribution.filter((r) => r[0] === 'TOTAL'),
    'current tax total',
  )
  if (
    total.length !== 5 ||
    Math.round(money(total[2]) * 100) !==
      Math.round((money(total[3]) + money(total[4])) * 100)
  )
    throw Error('Conflicting tax total')
  const amounts = distribution
    .slice(1, -1)
    .reduce((sum, r) => sum + Math.round(money(r[2]) * 100), 0)
  if (amounts !== Math.round(money(total[2]) * 100))
    throw Error('Incomplete tax distribution')
  taxes.get(year).yearly_tax_amount = money(total[2])
  taxes.get(year).millage_rate = money(total[1])
  for (const [y, rate] of grid('LevyRateHistory').slice(1)) {
    if (!/^20\d\d$/.test(y) || y >= year)
      throw invalidSourceRecord;
    const row = taxes.get(y)
    if (!row && money(rate) === 0) continue
    if (!row || row.millage_rate != null) throw invalidSourceRecord;
    row.millage_rate = money(rate)
  }
  for (const [y, tax] of taxes) {
    const refs =
      reported.has(y) || tax.millage_rate != null
        ? ['value', 'account']
        : ['value']
    const key = 'tax_' + y
    await attach('tax', tax, key, refs)
    for (const ref of refs) await link('tax_has_file', key, 'file_' + ref)
  }

  await emit('property', property, 'property', ['basic'])
  for (const edge of edges) await writeRelationship(edge)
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
