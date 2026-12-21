import { load } from 'cheerio'
const url = 'https://taxweb.iredellcountync.gov/PublicAccess/RealEstate.aspx'
const prefix = 'ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const parcel = /^(?!0{10})\d{10}\.\d{3}$/

function check(search, detail, id) {
  const grid = search('table[id$="_gridviewSearchResults"]')
  const rows = grid.find('tr')
  const cells = rows.eq(1).find('td')
  const label = (k) => clean(detail('#tableSelectedParcel [id$="_' + k + '"]').text())
  if (
    grid.length !== 1 ||
    rows.length !== 2 ||
    cells.length !== 8 ||
    clean(rows.eq(0).find('th').eq(2).text()) !== 'Property Address' ||
    clean(cells.eq(0).text()) !== id ||
    label('LabelParcelNumber') !== id ||
    !label('labelAccountNumber') ||
    clean(cells.eq(3).text()) !== label('labelAccountNumber') ||
    clean(cells.eq(7).text()) !== label('labelLegalDescription') ||
    detail('form#aspnetForm').attr('action') !== './RealEstate.aspx?ParcelNumber=' + id
  )
    throw invalidSourceRecord;
  const site = clean(cells.eq(2).text()).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(site) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|TBD|VACANT|UNASSIGNED|NO ADDRESS|UNAVAILABLE|NOT ASSIGNED)\b/.test(
      site,
    )
  )
    throw invalidSourceRecord;
  const buildings = detail('table[id$="_gridviewParcelBuilding"] tr').has('td')
  if (String(buildings.length) !== clean(cells.eq(1).text())) throw Error('Conflicting building counts')
  buildings.each((_, el) => {
    const row = detail(el).find('td')
    if (row.length !== 16 || clean(row.eq(8).text()).toUpperCase() !== site)
      throw invalidSourceRecord;
  })
  return site
}
function street(line) {
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#\s*)([A-Z0-9-]+)$/.exec(line)
  const parts = (match ? match[1] : line).split(' ')
  const number = parts.shift()
  const dir = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^(?:ST|AVE|BLVD|CIR|CT|DR|LN|PKWY|PL|RD|TER|TRL|WAY|HWY|LOOP|PATH|PASS|WALK|CV|TRCE|GRV|PT|RUN|XING|RDG|GLN|MTN|SQ|EXT|ALY|PLZ)$/.test(
      suffix,
    ) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|PO BOX|P O BOX|LOT|AND)\b/.test(name) ||
    /\b(?:UNK|UNKNOWN|NULL|NONE|UNASSIGNED|UNNAMED|UNAVAILABLE|NO STREET|NO SITUS|NO ADDRESS|NOT ASSIGNED|TBD|TBA|NOT AVAILABLE|VACANT|NA|N\/A|PENDING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Iredell',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match?.[2] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function number(text) {
  if (!text) return null
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) throw Error('Invalid assessment value')
  return Number(text.replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const get = (name) => captures.find((c) => c.name === name)?.request
  const query = get('search'),
    record = get('record'),
    ids = record?.multiValueQueryString?.ParcelNumber
  const id = ids?.[0]
  if (
    captures.length !== 2 ||
    record?.method !== 'GET' ||
    record.url !== url ||
    !Array.isArray(ids) ||
    ids.length !== 1 ||
    typeof id !== 'string' ||
    !parcel.test(id) ||
    Object.keys(record.multiValueQueryString).length !== 1 ||
    query?.method !== 'POST' ||
    query.url !== url ||
    query.multiValueQueryString ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const fields = query.body.split('&').map((x) => x.split('=').map(decodeURIComponent))
  const form = Object.fromEntries(fields)
  const values = ['MAP', 'BLK', 'PIN', 'CONDO'].map((k) => form[prefix + 'ctrlParcelNumber$txt' + k])
  if (
    fields.length !== 7 ||
    !form.__VIEWSTATE ||
    !form.__VIEWSTATEGENERATOR ||
    form[prefix + 'buttonSearch'] !== 'Search' ||
    values.join('/') !== [id.slice(0, 4), id.slice(4, 6), id.slice(6, 10), id.slice(11)].join('/')
  )
    throw invalidSourceRecord;
  const search = load(await readCapture('search')),
    $ = load(await readCapture('record'))
  const site = street(check(search, $, id))
  const label = (k) => clean($('#tableSelectedParcel [id$="_' + k + '"]').text())
  function table(key, headers) {
    const grid = $('table[id$="_gridviewParcel' + key + '"]')
    if (grid.length > 1 || grid.find('a[href*="Page$"]').length)
      throw Error('Ambiguous or incomplete ' + key)
    const rows = grid
      .find('tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .find('th,td')
          .toArray()
          .map((cell) => clean($(cell).text())),
      )
    if (headers && rows.shift()?.join('|') !== headers)
      throw invalidSourceRecord;
    return rows
  }
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function emit(type, data, name = type, source = 'record') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  for (const { name, request } of captures) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  await emit('normalized_address', site, 'normalized_address', 'search')
  const legal = label('labelLegalDescription')
  const land = table('MarketLandData')
    .slice(2)
    .filter((r) => r[0] && !/^Total/.test(r[0]))
  const zones = [...new Set(land.map((r) => r[2]).filter(Boolean))]
  const buildings = table('Building').slice(1)
  const b = buildings.length === 1 ? buildings[0] : null
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: buildings.length ? 'Building' : 'LandParcel',
  }
  if (zones.length === 1) property.zoning = zones[0]
  if (land.length && land.every((r) => /^SFR\b/.test(r[0]))) property.property_usage_type = 'Residential'
  if (buildings.length || number(label('labelOutbuilding')) > 0) property.build_status = 'Improved'
  else if (label('labelBuilding') === '0' && label('labelOutbuilding') === '0')
    property.build_status = 'VacantLand'
  if (b) {
    if (/^(?:1[6-9]|20)\d\d$/.test(b[1])) property.property_structure_built_year = Number(b[1])
    if (/^(?:1[6-9]|20)\d\d$/.test(b[2])) property.property_effective_built_year = Number(b[2])
    if (number(b[5]) > 0) property.total_area = String(number(b[5]))
    if (number(b[3]) > 0) property.area_under_air = String(number(b[3]))
    if (/^01 - SINGLE FAMILY RESIDENTIAL$/.test(table('BldgUseModel')[1]?.[0]))
      property.property_usage_type = 'Residential'
  }
  // Use a plat description rather than the (sometimes broader) neighborhood label.
  const plat = /^(?:L|LOT )\d+[A-Z]? ([A-Z][A-Z '-]*?)(?= (?:PH\s*\d|SEC\s*\d|ADDN\b|#\d|PB\s*\d))/.exec(
    legal,
  )
  if (plat && /\bPB\s*\d/.test(legal)) property.subdivision = plat[1]
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = /^(?:L|LOT )([0-9]+[A-Z]?)\b/.exec(legal)?.[1] || null
  const block = /\b(?:BLK |BLOCK )([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await emit('location', { lot, block, township: null, section: null, range: null })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Iredell County real estate record ' + id,
    original_url: url + '?ParcelNumber=' + id,
  })
  await link('property_has_file', 'property', 'file')
  const bills = table(
    'TaxBillsData',
    'Year|Bill#|Account#|Owner Name|RealValue|PersonalValue|TotalValue|OriginalBill Amount|Principal Due|Interest Due|Total Due|Last Payment Date',
  )
  const total = bills.pop()
  if (!bills.length || total?.[2] !== 'Grand Total') throw Error('Incomplete bill history')
  const years = new Set()
  let cents = 0
  const hasFees = table('TaxCodesData').some((row) => /fee/i.test(row[0]))
  for (const row of bills) {
    const [year, bill, , , real, personal, value, original] = row
    const assessed = number(real),
      amount = number(original)
    if (
      row.length !== 12 ||
      !/^\d{4}$/.test(year) ||
      !/^\d+$/.test(bill) ||
      years.has(year) ||
      assessed === null ||
      assessed + (number(personal) ?? 0) !== number(value) ||
      amount === null
    )
      throw invalidSourceRecord;
    years.add(year)
    cents += Math.round(amount * 100)
    const tax = {
      tax_year: Number(year),
      property_assessed_value_amount: assessed,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (!hasFees && !number(personal)) tax.yearly_tax_amount = amount
    const name = await emit('tax', tax, 'tax_' + year)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
  }
  if (Math.round(number(total[7]) * 100) !== cents) throw Error('Bill total disagrees with rows')
  await emit('tax_authority', {
    authority_name: 'Iredell County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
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
