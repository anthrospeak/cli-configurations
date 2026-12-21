import * as cheerio from 'cheerio'
const allowed = /^(result|summary|values|taxes)$/
const clean = (s) =>
  String(s ?? '')
    .replace(/[\s�]+/g, ' ')
    .trim()
function check(value, msg) {
  if (!value) throw Error(msg)
}
function money(s) {
  check(/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s), 'Invalid amount')
  const n = Number(s.replace(/[$,]/g, ''))
  check(Number.isFinite(n) && n < 1e12, 'Out-of-range amount')
  return n
}

function address(line, town, zip, state = 'CO', county = 'Elbert') {
  const street = clean(line).toUpperCase(),
    city = clean(town).toUpperCase()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|SW|NE|SE) )?([A-Z0-9][A-Z0-9 '.-]*?) (ST|AVE|RD|DR|PL|CIR|WAY|LN|CT|BLVD|PKWY|TRL|LOOP|TER|PT|HWY|SQ)(?: (N|S|E|W|NW|SW|NE|SE))?(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(
      street,
    )
  check(
    m &&
      !/\b(?:ST|AVE|RD|DR|LN|CT|WAY|BLVD|TRL|PL) \d/.test(m[3]) &&
      /[A-Z]/.test(m[3]) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      /^[A-Z]{2}$/.test(state) &&
      !/\b(?:TBD|UNKNOWN|UNNAMED|NONE|NULL|VACANT|UNASSIGNED|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNDETERMINED|UNSPECIFIED|UNLOCATED|NOT APPLICABLE|PENDING|UNAVAILABLE|NA|N A|NOT AVAILABLE|UNDEFINED|NO LOCATION|UNINCORPORATED|LOT|UNIT|BOX|STE|APT|SUITE|SPACE)\b/.test(
        [m[3], city, m[6]].join(' '),
      ) &&
      (!zip || /^(?!00000)\d{5}(?:-\d{4})?$/.test(zip)),
    'Missing or ambiguous property address',
  )
  return {
    country_code: 'US',
    state_code: state,
    county_name: county || undefined,
    city_name: city,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
  }
}
function propertyOf(id, legal, zoning) {
  check(legal, 'Missing legal description')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (zoning) property.zoning = zoning
  const sub = /Subdivision:\s*(.+?)(?=\s+(?:Lot|Block|Unit|Tract):|$)/i.exec(legal)
  if (sub) property.subdivision = sub[1]
  const location = {}
  for (const key of ['lot', 'block', 'township', 'range', 'section']) {
    const match = new RegExp('\\b' + key + ':\\s*([0-9A-Z.-]+?)(?=Subdivision:|\\s|$)', 'i').exec(legal)
    location[key] = match?.[1] || null
  }
  return { property, location }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const requests = {},
    pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  async function entity(name, data, keys) {
    await writeJson(name, data)
    for (const k of new Set(keys)) {
      check(requests[k], 'Missing evidence ' + k)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + k,
      )
    }
  }
  function verify(id) {
    for (const value of [
      input.parcel_id,
      input.parcel?.parcel_identifier,
      input.captures.request_identifier,
    ])
      check(value == null || value === id, 'Conflicting parcel identifier')
  }
  for (const { name: k, request: r } of input.captures.captures) {
    check(!requests[k] && allowed.test(k), 'Unexpected capture')
    requests[k] = r
    const bytes = readCaptureBytes(k)
    let body = ''
    for (let i = 0; i < bytes.length; i += 4096) body += String.fromCharCode(...bytes.slice(i, i + 4096))
    check(
      !/jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid|api_key/i.test(body),
      'Unexpected credentials',
    )
    pages[k] = cheerio.load(body)
    const key = 'source_http_request_' + k
    await writeJson(key, r)
    await link('source_http_request_has_source_document', key, input.capture_documents[k])
  }
  const base = 'https://services.elbertcounty-co.gov/assessor/taxweb/'
  const q = requests.result
  const id = /^AllTypes=ALL&docTypeTotal=8&ParcelNumberID=([1-9]\d{9})$/.exec(q?.body)?.[1]
  verify(id)
  const $ = pages.result,
    p = pages.summary
  const text = (node) => clean(node.text())
  check(
    id &&
      p &&
      q.method === 'POST' &&
      q.url === base + 'results.jsp' &&
      text($('body')).includes('ParcelNumberID = ' + id + ' Showing 1 result on 1 page'),
    'Wrong parcel search',
  )
  const found = $('a[href^="account.jsp?accountNum="]'),
    account = text(found.first())
  const path = 'account.jsp?accountNum=' + account
  check(
    /^R\d+$/.test(account) &&
      found.toArray().every((e) => $(e).attr('href') === path) &&
      text(found.find('font b')) === id &&
      text(p('#middle h1')) === 'Account: ' + account,
    'Conflicting parcel or account',
  )
  const summary = {}
  p('table.accountSummary strong').each((_, e) => {
    const k = text(p(e))
    if (!k) return
    check(!Object.hasOwn(summary, k), 'Duplicate summary field')
    summary[k] = text(p(e).parent().clone().children().remove().end())
  })
  check(
    summary['Parcel Number'] === id && summary['Situs Address'] && summary.City,
    'Incomplete summary',
  )
  const resultCell = found.find('td').eq(2).clone()
  resultCell.find('br').replaceWith('|')
  const [street, locality, ...extra] = text(resultCell).split('|').map(clean)
  const zip = locality?.slice(summary.City.length).trim()
  check(
    !summary.Unit &&
      !summary['Unit Number'] &&
      (!summary.ZipCode || summary.ZipCode === zip) &&
      (!summary['Zip Code'] || summary['Zip Code'] === zip) &&
      street === summary['Situs Address'] &&
      locality?.startsWith(summary.City) &&
      !extra.length,
    'Situs conflict',
  )
  const addr = address(street, summary.City, zip)
  const legal = summary['Legal Summary']
  const { property, location } = propertyOf(id, legal, summary.Zoning)
  const menu = p('#left a.null')
    .toArray()
    .map((a) => ({
      url: p(a).attr('href'),
      label: text(p(a)),
      section: text(p(a).prevAll('b').first()),
    }))
  const expected = { summary: { url: path, label: 'Account Summary' } }

  expected.values = menu.find((a) => a.label === 'Assessment History')
  expected.taxes = menu.find((a) => a.label === 'Tax History')

  check(Object.keys(requests).length === 1 + Object.keys(expected).length, 'Incomplete account evidence')
  for (const [k, item] of Object.entries(expected)) {
    const r = requests[k],
      params = r?.multiValueQueryString,
      doc = params?.doc?.[0],
      s = pages[k]
    check(
      item &&
        r?.method === 'GET' &&
        r.url === base + 'account.jsp' &&
        params?.accountNum?.length === 1 &&
        params.accountNum[0] === account &&
        text(s('#middle h1')).split(' ')[1] === account,
      'Account detail mismatch ' + k,
    )
    if (k === 'summary') check(Object.keys(params).length === 1, 'Wrong summary')
    else
      check(
        Object.keys(params).length === 2 &&
          params.doc.length === 1 &&
          /^[A-Za-z0-9.]+$/.test(doc) &&
          item.url === path + '&doc=' + doc &&
          s('#left a.null[href="' + item.url + '"]').length === 1,
        'Wrong account document ' + k,
      )
  }

  function rows(doc, selector) {
    return doc(selector)
      .toArray()
      .map((tr) =>
        doc(tr)
          .children('td,th')
          .toArray()
          .map((td) => text(doc(td))),
      )
  }
  let files = 0
  async function file(k, title) {
    const key = 'file_' + ++files
    await entity(key, { name: title, original_url: base + expected[k].url }, [k])
    await link('property_has_file', 'property', key)
    return key
  }
  const keys = ['summary']
  await entity('normalized_address', addr, ['result', 'summary'])
  await entity('location', location, keys)

  await entity('property', property, keys)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  check(
    expected.values.url.endsWith('&doc=AccountValue') && expected.taxes.url.endsWith('&doc=TaxDocument'),
    'Wrong tax documents',
  )
  const [head, ...roll] = rows(pages.values, '.iDoc table.tableHtmlLayout > tbody > tr')
  const years = head.slice(1)
  check(
    head[0] === 'Type' && years.length && new Set(years).size === years.length && roll.length === 10,
    'Invalid value history',
  )
  const [header, ...charges] = rows(pages.taxes, '.iDoc table tr')
  const summaryTaxes = p('table.accountSummary table').filter(
    (_, e) => text(p(e).find('th')) === 'Tax YearTaxes',
  )
  check(
    header.join('|') === 'Tax Year|Taxes' &&
      charges.length &&
      summaryTaxes.length === 1 &&
      JSON.stringify(rows(p, summaryTaxes.find('tr'))) === JSON.stringify([header, ...charges]),
    'Tax summary conflict',
  )
  const current = text(p('table.accountSummary caption'))
  const mills =
    /Mill Levy Total\s*:\s*([\d.]+) Mill Levy School\s*:\s*([\d.]+) Mill Levy Non-School\s*:\s*([\d.]+)/.exec(
      current,
    )
  check(
    mills && Math.abs(Number(mills[1]) - Number(mills[2]) - Number(mills[3])) < 0.0001,
    'Millage conflict',
  )
  const actual =
    /Actual \((\d{4})\)\s*(\$[\d,]+)\s*School Assessed\s*(\$[\d,]+)\s*Primary Assessed\s*(\$[\d,]+)/.exec(
      text(p('.accountSummary')).replace(/\s+/g, ' '),
    )
  check(actual && years[0] === actual[1], 'Invalid current assessment')
  const assessed = new Map()
  for (const [i, year] of years.entries()) {
    check(/^(?:19|20)\d{2}$/.test(year), 'Invalid year')
    function amount(label) {
      const matches = roll.filter((r) => r[0] === label)
      check(matches.length === 1 && matches[0].length === head.length, 'Missing assessment ' + label)
      return money(matches[0][i + 1])
    }
    const market = amount('Total School Actual Value'),
      primary = amount('Total Non-School Assessed Value')
    const building = amount('Improvements'),
      land = amount('Land'),
      school = amount('Total School Assessed Value')
    check(
      market === building + land && amount('Total Non-School Actual Value') <= market,
      'Market value mismatch',
    )
    for (const part of ['School', 'Non-School'])
      check(
        amount('Improvements Assessed ' + part) + amount('Land Assessed ' + part) ===
          amount('Total ' + part + ' Assessed Value'),
        'Assessed components disagree',
      )
    const tax = {
      tax_year: Number(year),
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: market,
      property_assessed_value_amount: primary,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Before the split rates the source repeats market value in the school column.
    if (school !== market) tax.school_taxable_value_amount = school
    if (!i) {
      check(
        money(actual[2]) === market && money(actual[3]) === school && money(actual[4]) === primary,
        'Current assessment mismatch',
      )
      tax.millage_rate = Number(mills[1])
    }
    assessed.set(year, tax)
  }
  const seenYears = new Set()
  for (const [label, amount] of charges) {
    const year = label.replace(/^\*\s*/, '')
    check(assessed.has(year) && !seenYears.has(year), 'Unknown or duplicate tax year')
    seenYears.add(year)
    const n = money(amount)
    // A starred figure is an estimate, not an annual charge.
    if (!label.startsWith('*')) assessed.get(year).yearly_tax_amount = n
  }
  const valueFile = await file('values', 'Elbert assessment history ' + account)
  const taxFile = await file('taxes', 'Elbert tax history ' + account)
  for (const [year, tax] of assessed) {
    const k = 'tax_' + year
    const refs = ['values']
    if (tax.millage_rate != null) refs.push('summary')
    if (tax.yearly_tax_amount != null) refs.push('taxes')
    await entity(k, tax, refs)
    await link('property_has_tax', 'property', k)
    await link('tax_has_file', k, valueFile)
    if (tax.yearly_tax_amount != null) await link('tax_has_file', k, taxFile)
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["detail#","owner#","transfer#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
