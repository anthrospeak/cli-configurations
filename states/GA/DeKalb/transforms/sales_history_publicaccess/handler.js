import * as cheerio from 'cheerio'
const pages = { land: 'land', sales: 'dek_sales' }
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const suffixes =
  'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
    ' ',
  )
function street(line, city, state, postal, unit) {
  const match = /^([1-9]\d*) (.+)$/.exec(line)
  const zip = /^([0-9]{5})(?:-(\d{4})?)?$/.exec(postal)
  const bad =
    /^(?:NONE|N\/?A|NO ADDRESS|NULL|UNKNOWN|UNASSIGNED|UNNAMED|UNINCORPORATED|TBD|VACANT|NOT AVAILABLE|NO NAME|NOT ASSIGNED|UNDEFINED|TBA|NO STREET|NOT FOUND|NOT APPLICABLE)$/i
  if (
    !match ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    bad.test(city) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  const tokens = match[2].split(' ')
  const dir = (x) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some(dir) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|FLOOR|PO BOX)\b|#/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function table($, name) {
  const el = $('table[id="' + name + '"]')
  if (el.length !== 1) throw Error('Missing or duplicate ' + name)
  return el
}
function fields($, name) {
  const data = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, el) => {
      const key = clean($(el).children('td.DataletSideHeading').text())
      if (!key) return
      const cell = $(el).children('td.DataletData')
      if (key in data || cell.length !== 1) throw Error('Conflicting ' + name + ' field ' + key)
      cell.find('br').replaceWith(' ')
      data[key] = clean(cell.text())
    })
  return data
}
function rows($, name, headers) {
  const el = table($, name)
  el.find('td.DataletTopHeading br').replaceWith(' ')
  const read = (nodes) => nodes.toArray().map((td) => clean($(td).text()))
  if (read(el.find('td.DataletTopHeading')).join('|') !== headers)
    throw Error('Unexpected ' + name + ' headings')
  const list = []
  el.find('tr').each((_, tr) => {
    const cells = read($(tr).children('td.DataletData'))
    if (!cells.length) {
      if (!$(tr).find('td.DataletTopHeading').length && clean($(tr).text()))
        throw Error('Unrecognized ' + name + ' row')
      return
    }
    if (cells.length !== headers.split('|').length) throw Error('Incomplete ' + name + ' row')
    list.push(cells)
  })
  if (!list.length) throw Error('No ' + name + ' records')
  return list
}
function amount(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(raw)) throw Error('Invalid dollar amount')
  return Number(raw.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, ...keys) {
    await writeJson(name, value)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  const data = {},
    captures = input.captures.captures
  if (captures.length !== Object.keys(pages).length) throw invalidSourceRecord;
  let id, streetLine, year
  for (const [key, mode] of Object.entries(pages)) {
    const req = captures.find((c) => c.name === key)?.request
    const q = req?.multiValueQueryString
    if (
      req?.url !== 'https://publicaccess.dekalbtaxga.gov/datalets/datalet.aspx' ||
      req.method !== 'GET' ||
      Object.keys(q).length !== 3 ||
      q.mode.length !== 1 ||
      q.mode[0] !== mode ||
      q.UseSearch.length !== 1 ||
      q.UseSearch[0] !== 'no' ||
      q.pin.length !== 1 ||
      !/^\d{2} \d{3} \d{2} \d{3}$/.test(q.pin[0])
    )
      throw invalidSourceRecord;
    id ??= q.pin[0]
    const $ = cheerio.load(await readCapture(key))
    data[key] = $
    const line = clean($('td.DataletHeaderBottom[align=right]').text())
    streetLine ??= line
    year ??= $('#hdXTaxYr').attr('value')
    if (
      /^(?:0+|9+)$/.test(id.replace(/ /g, '')) ||
      /withheld by request|\bTEST PARCEL\b/i.test($('td.DataletHeaderBottom,.holder').text())
    )
      throw invalidSourceRecord;
    if (
      q.pin[0] !== id ||
      clean($('td.DataletHeaderTop').text()) !== 'PARID: ' + id ||
      !line ||
      streetLine !== line ||
      !/^\d{4}$/.test(year) ||
      Object.entries({ hdPin: id, hdXPin: id, hdMode: mode.toUpperCase(), hdXTaxYr: year }).some(
        ([field, v]) =>
          $('input[id="' + field + '"]').length !== 1 || $('#' + field).attr('value') !== v,
      )
    )
      throw invalidSourceRecord;
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    const doc = input.capture_documents?.[key]
    if (doc) await link('source_http_request_has_source_document', source, doc)
    const original_url = req.url + '?mode=' + mode + '&UseSearch=no&pin=' + encodeURIComponent(id)
    await entity('file', 'file_' + key, { name: 'DeKalb County ' + key, original_url }, key)
  }
  const parcel = fields(data.land, 'Parcel')
  if (parcel['Parcel ID'] !== id || parcel.Address !== streetLine || !('Unit' in parcel))
    throw invalidSourceRecord;
  const address = {
    ...street(parcel.Address, parcel.City, 'GA', parcel['Zip Code'], parcel.Unit),
    county_name: 'DeKalb',
  }
  await entity('normalized_address', 'normalized_address', address, 'land')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    zoning: parcel.Zoning === '-' ? null : parcel.Zoning || null,
  }
  if (/\bRESIDENTIAL\b/.test(parcel.Class)) property.property_usage_type = 'Residential'
  if (/^\d+$/.test(parcel['Living Units']))
    property.number_of_units = Number(parcel['Living Units'])
  await entity('property', 'property', property, 'land')
  await link('property_has_address', 'property', 'normalized_address')
  for (const key of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + key)
  // The schema requires this edge. The parcel page does not report PLSS coordinates.
  await entity(
    'location',
    'location',
    { block: null, township: null, range: null, section: null },
    'land',
  )
  await link('property_has_location', 'property', 'location')
  const sales = rows(
    data.sales,
    'Sales',
    'Sale Date|Price|Tran Code|Grantor|Grantee|Instrument|Book/Page',
  )
  const detail = fields(data.sales, 'Sales Detail')
  const count = /Sales Detail\s*1 of (\d+)\s/.exec(
    clean(data.sales('.holder').text().replace(/\s+/g, ' ')),
  )
  if (!count || Number(count[1]) !== sales.length) throw invalidSourceRecord;
  if (
    !sales.some(
      ([date, price, , seller, buyer, , book]) =>
        detail['Sale Date'] === date &&
        detail['Seller 1'] === seller &&
        detail['Buyer 1'] === buyer &&
        Boolean(detail.Price) === Boolean(price) &&
        (!price || amount(detail.Price) === amount(price)) &&
        detail.Book + ' / ' + detail.Page === book,
    )
  )
    throw invalidSourceRecord;
  for (const [i, row] of sales.entries()) {
    const [date, price, code] = row
    const iso = date.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (!/^\d{4}-\d\d-\d\d$/.test(iso) || new Date(iso).toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
    const transfer = { ownership_transfer_date: iso }
    // A multiple-parcel price is not allocated to this property.
    if (price && !/multiple parcel/i.test(code)) transfer.purchase_price_amount = amount(price)
    const ref = 'sales_history_' + i
    await entity('sales_history', ref, transfer, 'sales')
    if (!i) {
      await link('property_has_sales_history', 'property', ref)
      await link('sales_history_has_file', ref, 'file_sales')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["exemptions","profile","residential","sale#","values"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
