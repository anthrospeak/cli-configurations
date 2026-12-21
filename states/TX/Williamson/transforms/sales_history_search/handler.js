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
  if (!/^R\d+$/.test(id) || requests.card.url !== 'https://search.wcad.org/Property-Detail/PropertyQuickRefID/' + id ||
      $('[id$="_View_tdPropertyID"]').length !== 1 || $('[id$="_View_tdPropertyAddress"]').length !== 1 ||
      cell($, 'tdGIPropertyStatus') !== 'Active' ||
      !cell($, 'tdGIAccount') || !text)
    throw invalidSourceRecord;
  // The item description repeats the same record's parcel and situs.
  const descriptions = [...html.matchAll(/ItemDescription"\]\s*=\s*"([^"]+)"\s*\+\s*" - "\s*\+\s*"([^"]+)"/g)]
  if (!descriptions.length || descriptions.some(m => m[1] !== id || upper(m[2]) !== text))
    throw invalidSourceRecord;
  const site = text.match(/^([^,]+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (!site) throw invalidSourceRecord;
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
  const sales = rows($, 'tblSalesHistoryData')
  const chronological = (date) => {
    const [month, day, year] = date.split('/')
    return Number(year) * 10000 + Number(month) * 100 + Number(day)
  }
  const instruments = new Set()
  for (const row of sales) {
    const number = row[3]
    if (!number || number === '-') continue
    if (instruments.has(number)) throw Error('Duplicate or conflicting deed number')
    instruments.add(number)
  }
  sales.sort((a, b) => chronological(b[0]) - chronological(a[0]))
  for (const [i, [date, seller, buyer, instrument, volumePage]] of sales.entries()) {
    const m = date.match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/)
    if (!m || sales[i].length !== 5) throw invalidSourceRecord;
    const ownership_transfer_date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
    if (new Date(ownership_transfer_date).toISOString().slice(0, 10) !== ownership_transfer_date)
      throw invalidSourceRecord;
    const sale = await emit('sales_history', 'sales_history_' + i, { ownership_transfer_date })
    if (i === 0) await link('property_has_sales_history', 'property', sale)
    // This group has no deed or party relationships. Identify the exact row
    // in the public appraisal history and preserve deed entities in County.
    const label = [instrument, volumePage].filter((x) => x && x !== '-').join(' ')
    const file = await emit('file', 'file_' + i, {
      name: 'WCAD deed history ' + date + ' ' + label,
      original_url: requests.card.url,
    })
    await link('property_has_file', 'property', file)
    if (i === 0) await link('sales_history_has_file', sale, file)
  }
  if (!sales.length) throw noPublishedTransfer;
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
