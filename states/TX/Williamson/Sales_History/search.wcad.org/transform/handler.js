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
  const tokens = upper(line).split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix && tokens.length > 1) tokens.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|#)/.test(t))
  )
    throw Error('Ambiguous street or unit')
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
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
  const gis = JSON.parse(await readCapture('gis'))
  const a = gis.features?.[0]?.attributes
  const id = a?.PropertyID
  const seed =
    input.parcel?.parcel_identifier ?? input.parcel?.parcel_id ?? input.captures.request_identifier
  if (seed && String(seed) !== id) throw Error('Seed parcel does not match WCAD PropertyID')
  const $ = cheerio.load(await readCapture('card'))
  const site = upper(a?.SITEADDRESS).match(/^(.+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    !/^\d+$/.test(id) ||
    requests.gis.multiValueQueryString?.where?.join() !== "PropertyID='" + id + "'" ||
    !/^R\d+$/.test(a.PARCELID) ||
    !requests.card.url.endsWith('/' + a.PARCELID) ||
    cell($, 'tdPropertyID') !== a.PARCELID ||
    cell($, 'tdGIPropertyStatus') !== 'Active' ||
    !site ||
    a.UNIT ||
    upper(cell($, 'tdPropertyAddress')) !== site[0]
  )
    throw Error('WCAD ID or situs mismatch')
  const supplied = input.address?.full_address || input.address?.unnormalized_address
  if (supplied && upper(supplied) !== site[0] && upper(supplied) !== site[1])
    throw Error('Conflicting seed address')
  const address = street(site[1], site[2], site[3], site[4])
  if (address.unit_identifier) throw Error('Unit collateral needs independent identification')
  await emit('normalized_address', 'normalized_address', address, 'gis')
  const legal = cell($, 'tdGILegalDescription')
  const lot = upper(legal).match(/\bLOT\s+([\w-]+)/)?.[1] ?? null
  const block = upper(legal).match(/\bBLOCK\s+([\w-]+)/)?.[1] ?? null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (a.USEDSCRP === 'Residential') property.property_usage_type = 'Residential'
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
  const point = gis.features[0].centroid
  if (point?.x > -99 && point.x < -96 && point.y > 29 && point.y < 32) {
    location.longitude = point.x
    location.latitude = point.y
  }
  await emit('location', 'location', location)
  await link('location_has_source_http_request', 'location', 'source_http_request_gis')
  await link('property_has_location', 'property', 'location')
  const sales = rows($, 'tblSalesHistoryData')
  const chronological = (date) => {
    const [month, day, year] = date.split('/')
    return Number(year) * 10000 + Number(month) * 100 + Number(day)
  }
  sales.sort((a, b) => chronological(b[0]) - chronological(a[0]))
  for (const [i, [date, seller, buyer, instrument, volumePage]] of sales.entries()) {
    const m = date.match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/)
    if (!m) throw Error('Unrecognized WCAD deed date')
    const ownership_transfer_date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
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
  if (!sales.length) throw Error('No WCAD deed history')
}
