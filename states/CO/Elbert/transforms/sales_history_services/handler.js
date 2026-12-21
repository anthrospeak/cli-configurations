import * as cheerio from 'cheerio'
const allowed = /^(result|summary|transfer\d+)$/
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
function day(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d{2})$/.exec(s)
  check(m, 'Missing transfer date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  check(
    new Date(iso).toISOString().slice(0, 10) === iso && iso !== '1899-12-30' && iso !== '1900-01-01',
    'Invalid sale date',
  )
  return iso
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

function grouped(s) {
  return /multiple|multi[- ]?(?:parcel|lot|account)|bulk|assemblage|lots?\s+\w+\s*(?:and|&|,|\/)|\d+\s+(?:parcels|lots|accounts)|includes? (?:other|additional)|part of|combined|package|\b(?:multiple|several)\s+(?:properties|tracts)|\b(?:lots|parcels|tracts)\b|multi[- ]?property/i.test(
    s,
  )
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
  function requireList(prefix, items) {
    for (const [i, item] of items.entries()) expected[prefix + i] = item
  }
  const transfers = menu.filter((a) => a.section === 'Transfers')
  requireList('transfer', transfers)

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
  function fields(doc) {
    const out = {}
    doc('.iDoc .fieldLabel').each((_, e) => {
      const k = text(doc(e)),
        v = text(doc(e).nextAll('.field').first())
      if (!k || !v) return
      check(!out[k] || out[k] === v, 'Ambiguous field ' + k)
      out[k] = v
    })
    return out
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
  // The assessor also lists notices, affidavits and future interests under Transfers.
  // Preserve those pages, but do not assert present ownership changed on their dates.
  const deedTypes = {
    'JT WARRANTY DEED': 'Joint Tenancy Deed',
    'WARRANTY DEED': 'Warranty Deed',
    'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    'QUIT CLAIM DEED': 'Quitclaim Deed',
    'QUITCLAIM DEED': 'Quitclaim Deed',
    'PUBLIC TRUSTEES CONFIRMATION DEED': "Trustee's Deed",
    'BARGAIN AND SALE DEED': 'Bargain and Sale Deed',
    'PERSONAL REPRESENTATIVE DEED': 'Personal Representative Deed',
    'PERSONAL REPRESENTATIVES DEED': 'Personal Representative Deed',
    'TRUSTEES DEED': "Trustee's Deed",
  }
  const table = p('table.accountSummary table').filter(
    (_, e) => text(p(e).find('tr').first().find('b')) === 'Sale DateSale PriceDoc Description',
  )
  const transferRows = table.find('tr').slice(1).toArray()
  check(
    table.length === 1 && transfers.length && transfers.length === transferRows.length,
    'Missing transfer rows',
  )
  const sales = [],
    numbers = new Set()
  // The document menu is ordered by reception, the overview by sale date.
  for (const tr of transferRows) {
    const href = p(tr).find('a').first().attr('href')
    const i = transfers.findIndex((a) => a.url === href)
    check(i >= 0, 'Unlinked transfer')
    const key = 'transfer' + i,
      page = pages[key],
      f = fields(page),
      item = transfers[i]
    const cells = p(tr).children('td')
    const [date, price, type] = cells.toArray().map((td) => text(p(td)))
    const no = f['Reception Number']
    check(
      cells.length === 3 &&
        no &&
        /^[A-Z0-9-]+$/.test(no) &&
        no === item.label &&
        !numbers.has(no) &&
        p(tr).find('a').length >= 2 &&
        p(tr)
          .find('a')
          .toArray()
          .every((a) => p(a).attr('href') === item.url) &&
        text(page('#middle h1')) === 'Account: ' + account + ' ' + type &&
        f['Sale Date'] === date &&
        money(price || '0') === money(f['Sale Price'] || '0'),
      'Inconsistent transfer ' + i,
    )
    numbers.add(no)
    const instrument = await file(key, 'Elbert ' + type + ' ' + no)
    const ids = (f['Parcel Number'] || '').split(/[,;\s]+/),
      accounts = (f['Account Number'] || '').split(/[,;\s]+/)
    check(ids.includes(id) && accounts.includes(account), 'Transfer parcel or account mismatch ' + no)
    // JTQ2 has a priced transfer, grantor and grantee, but no expanded deed type.
    if (!Object.hasOwn(deedTypes, type) && type !== 'JTQ2') {
      check(
        /^(?:State?ment Of Authority|NED|NOTICE OF ELECTION.*|CERTIFICATE OF PURCHASE|SUPPLEMENTAL AFFIDAVIT|BENEFICI?ARY DEED|.*DEATH CERTIFICATE.*|AFFIDAVIT.*|RELEASE.*|DEED OF TRUST|.*LIEN.*)$/.test(
          type,
        ),
        'Review transfer type ' + type,
      )
      continue
    }
    const sale = { ownership_transfer_date: day(date) }
    if (
      price &&
      money(price) > 0 &&
      ids.length === 1 &&
      accounts.length === 1 &&
      !grouped(legal + ' ' + (f.Remarks || ''))
    )
      sale.purchase_price_amount = money(price)
    sales.push({ sale, key, no, f, type, instrument, page })
  }
  check(sales.length, 'No supported title transfers')
  sales.sort(
    (a, b) =>
      b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date) ||
      b.no.localeCompare(a.no),
  )
  for (const [i, { sale, key, no, f, type, instrument, page }] of sales.entries()) {
    const name = 'sales_history_' + (i + 1)
    await entity(name, sale, ['summary', key])
    // Sales History has one property edge and one file edge. Older sales retain their own requests.
    if (!i) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, instrument)
    }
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
  const other = new Set(["detail#","owner#","taxes","values"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
