import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function num(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw Error('Invalid numeric field')
  return Number(value.replace(/,/g, ''))
}
function post(request) {
  if (
    request.url !== url ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    !request.body
  )
    throw Error('Unexpected Cabarrus POST')
  const fields = {}
  for (const pair of request.body.split('&')) {
    const [key, raw] = pair.split('=').map(decodeURIComponent)
    if (Object.hasOwn(fields, key)) throw Error('Duplicate form field')
    fields[key] = raw
  }
  return fields
}
function checkId(input, id) {
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    /^0+$/.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
}
async function context(
  { input, readCapture, writeJson, writeRelationship },
  primary,
) {
  const captures = input.captures.captures
  const key = (name) => 'source_http_request_' + name
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const requests = {}
  for (const { name, request } of captures) {
    if (!input.capture_documents[name] || Object.hasOwn(requests, name))
      throw Error('Missing or duplicate capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link(
      'source_http_request_has_source_document',
      key(name),
      input.capture_documents[name],
    )
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  async function page(name) {
    const $ = cheerio.load(await readCapture(name))
    if (!/Cabarrus County, NC/.test(clean($('body').text())))
      throw invalidSourceRecord;
    return $
  }
  async function property(data, address, label) {
    await put('property', data)
    await put('normalized_address', address)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      lot: /\bLT ([\w-]+)/.exec(legal)?.[1] || null,
      block: /\bBLK ([\w-]+)/.exec(legal)?.[1] || null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
    await put('file', {
      name: 'Cabarrus County ' + label + ' ' + data.parcel_identifier,
      original_url: url,
    })
    await link('property_has_file', 'property', 'file')
  }
  return { requests, put, link, page, property, key }
}
function site(line) {
  const tokens = clean(line).toUpperCase().split(' ')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|NONE|UNNAMED|NULL|NO ADDRESS|NO SITUS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE|TBD|TBA|VACANT|MULTIPLE|VARIOUS|NA|UNADDRESSED|PO BOX|P O BOX)\b/.test(
      tokens.join(' '),
    )
  )
    throw invalidSourceRecord;
  const number = tokens.shift()
  const dir = /^(N|S|E|W|NE|SW|NW|SE)$/
  const pre = dir.test(tokens[0]) ? tokens.shift() : null
  const suffixes =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Rdg Walk'.split(
      ' ',
    )
  const idx = tokens.findIndex(
    (t, i) => i > 0 && suffixes.some((v) => v.toUpperCase() === t),
  )
  const street = tokens.splice(0, Math.max(0, idx)).join(' ')
  const type = tokens.shift()
  const suffix = suffixes.find((v) => v.toUpperCase() === type)
  const post = dir.test(tokens[0]) ? tokens.shift() : null
  let unit = null
  if (/^(UNIT|APT|SUITE|STE|#)$/.test(tokens[0])) {
    tokens.shift()
    unit = tokens.shift() || ''
  } else if (tokens[0]?.startsWith('#')) unit = tokens.shift().slice(1)
  const city = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street + ' ' + city) ||
    (pre && post) ||
    (unit != null && !/^[A-Z0-9-]+$/.test(unit)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Cabarrus',
    city_name: city || null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
  }
}
const url = 'https://tax.cabarruscounty.us/TaxBill.aspx'
const target =
  'ctl00$contentplaceholderTaxBillSearchResults$tabcontainerSearchResults$tabpanelRegular$usercontrolTaxBillSearchResultsRegular$gridviewSearchResults'
function bills($, id) {
  const grid = $('table[id$="_gridviewSearchResults"]')
  if (
    grid.length !== 1 ||
    clean(grid.find('th').text()).replace(/\s/g, '') !==
      'YearBill#Account#OwnerNameOwnerName2OrigLevyBalanceDiscYearPropertyIDPropertyAddress'
  )
    throw Error('Missing or unexpected regular bill grid')
  const seen = new Set()
  const rows = grid
    .find('tr')
    .toArray()
    .slice(1)
    .map((row, i) => {
      const cells = $(row).find('td')
      const field = (n) => clean(cells.eq(n).text())
      const key = /^(20\d\d|19\d\d) (\d+)$/.exec(field(0))
      if (
        !key ||
        seen.has(key[1]) ||
        cells.length !== 9 ||
        clean(cells.eq(7).html().split(/<br\b/i)[0].replace(/^<b>\s*/i, '')) !== id ||
        !cells
          .eq(0)
          .find('a')
          .attr('href')
          ?.includes("'" + target + "','Select$" + i + "'")
      )
        throw invalidSourceRecord;
      seen.add(key[1])
      return {
        year: Number(key[1]),
        bill: key[2],
        address: field(8),
        levy: field(4),
        account: field(1),
        index: i,
      }
    })
  if (!rows.length) throw invalidSourceRecord;
  const current = rows.reduce((a, b) => (a.year > b.year ? a : b))
  const address = site(current.address)
  // Older bills can omit the city or compass point, or print that point ahead of the street.
  // Only the newest bill supplies the output address. Reject incompatible history.
  for (const row of rows) {
    const other = site(row.address)
    const direction = (x) =>
      x.street_pre_directional_text || x.street_post_directional_text
    if (
      [
        'street_number',
        'street_name',
        'street_suffix_type',
        'unit_identifier',
      ].some((k) => other[k] !== address[k]) ||
      (other.city_name && other.city_name !== address.city_name) ||
      (direction(other) && direction(other) !== direction(address))
    )
      throw invalidSourceRecord;
  }
  return { rows, current, address }
}
function checkBill($, id, r) {
  const value = (k) => {
    const node = $(
      '[id$="_UsercontrolTaxBillSelectedBillDisplay_label' + k + '"]',
    )
    if (node.length !== 1) throw Error('Missing bill field ' + k)
    return clean(node.text())
  }
  if (
    value('parNumValue') !== id ||
    value('BillNumberValue') !== r.bill ||
    value('AccountNumberValue') !== r.account ||
    value('PropertyAddress') !== r.address ||
    value('OriginalLevyValue') !== r.levy
  )
    throw invalidSourceRecord;
  return value
}
async function mapPreparedRecord(helpers) {
  const { requests, page, property, put, link, key } = await context(
    helpers,
    'bills',
  )
  const req = requests.bills
  const id = req?.multiValueQueryString?.parcel?.[0]
  checkId(helpers.input, id)
  if (
    req.method !== 'GET' ||
    req.url !== url ||
    req.multiValueQueryString.parcel.length !== 1 ||
    Object.keys(req.multiValueQueryString).length !== 1
  )
    throw invalidSourceRecord;
  const { rows, current, address } = bills(await page('bills'), id)
  if (Object.keys(requests).length !== rows.length + 1)
    throw invalidSourceRecord;
  for (const row of rows.sort((a, b) => b.year - a.year)) {
    const source = 'bill' + row.year
    const fields = post(requests[source])
    const prefix =
      'ctl00$contentplaceholdertaxBillSearch$UsercontrolTaxbillSearch$ctrlParcelNumber$txt'
    if (
      ['Sheet', 'Block', 'Parcel', 'Interest']
        .map((k) => fields[prefix + k])
        .join('') !== id
    )
      throw invalidSourceRecord;
    if (
      fields.__EVENTTARGET !== target ||
      fields.__EVENTARGUMENT !== 'Select$' + row.index
    )
      throw invalidSourceRecord;
    const $ = await page(source)
    const value = checkBill($, id, row)
    const selected = bills($, id).rows[row.index]
    if (JSON.stringify(selected) !== JSON.stringify(row))
      throw invalidSourceRecord;
    const building = num(value('BuildingValue')),
      land = num(value('MarketLandValue')),
      other = num(value('OBXFValue'))
    const assessed = num(value('RealtyPropertyValueValue'))
    if (
      assessed !== building + other + land ||
      num(value('PersonalValueValue')) !== 0
    )
      throw Error('Inconsistent realty valuation')
    if (row === current) {
      await property(
        {
          parcel_identifier: id,
          property_type: building > 0 ? 'Building' : 'LandParcel',
          property_legal_description_text: value('LegalValue') || null,
        },
        address,
        'real estate bills',
      )
      await link('property_has_source_http_request', 'property', key(source))
      await link('location_has_source_http_request', 'location', key(source))
    }
    const name = await put(
      'tax',
      {
        tax_year: row.year,
        yearly_tax_amount: num(row.levy),
        property_building_amount: building,
        property_land_amount: land,
        property_assessed_value_amount: assessed,
        property_exemption_amount: num(value('ElderlyExemptValue')),
        property_taxable_value_amount: num(value('TaxableValueValue')),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'tax_' + row.year,
      source,
    )
    await link('tax_has_source_http_request', name, key('bills'))
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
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
