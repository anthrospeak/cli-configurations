const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{5}$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Rockingham',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://www.ustaxdata.com/nc/rockingham/'
const amount = (v) => {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(v)) throw Error('Invalid amount: ' + v)
  return Number(v.replace(/,/g, ''))
}
function table(html, load, title) {
  const $ = load(html)
  if (!clean($('title').text()).startsWith('ROCKINGHAM COUNTY TAX RECORD APPLICATION - ' + title))
    throw invalidSourceRecord;
  const rows = $('tr')
    .toArray()
    .filter((r) => !$(r).find('table').length)
    .map((r) =>
      $(r)
        .children('td')
        .toArray()
        .map((c) => clean($(c).text())),
    )
  function row(label, offset = 0) {
    const hits = rows.filter((r) => r[0] === label)
    if (hits.length !== 1) throw Error('Missing or repeated ' + label)
    return rows[rows.indexOf(hits[0]) + offset]
  }
  function block(label) {
    const headers = $('td')
      .toArray()
      .filter((c) => !$(c).find('table').length && clean($(c).text()) === label)
    if (headers.length !== 1) throw Error('Missing or ambiguous ' + label)
    return $(headers[0])
      .closest('table')
      .next('table')
      .find('td')
      .toArray()
      .map((c) => clean($(c).text()))
      .filter(Boolean)
  }
  return { $, row, block, field: (label) => row(label)[1] }
}
async function collect(id, read, load) {
  if (!valid(id)) throw invalidSourceRecord;
  const parcel = { parcelID: [id] }
  const a = table(await read('account', 'account.cfm', parcel), load, 'ACCOUNT INFORMATION')
  const year = Number(
    clean(a.$('body').text()).match(/ALL VALUES DISPLAYED FOR (20\d\d) ARE SUBJECT TO CHANGE/)?.[1],
  )
  const pin = a.field('PIN')
  if (!year || a.field('PARCEL ID NO.') !== id || !/^\d{4} \d\d \d\d \d{4} \d\d$/.test(pin))
    throw invalidSourceRecord;
  const lines = a.block('PROPERTY LOCATION ADDRESS')
  if (lines.length !== 1) throw Error('Expected one property site')
  const street = lines[0]
  const address = situs(street)
  const legal = clean(a.field('LEGAL DESC').padEnd(25, ' ') + a.row('LEGAL DESC', 1)[1]) || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  const location = {
    township: null,
    range: null,
    section: null,
    block: legal?.match(/\bBLK (\w+)/)?.[1] || null,
    lot: legal?.match(/\bLOT (\d+)\b/)?.[1] || null,
  }
  const use = a.field('LAND USE DESC')
  if (use === 'SINGLE FAMILY RES') {
    property.property_usage_type = 'Residential'
    property.number_of_units = 1
    property.property_type = 'Building'
  }
  const out = { property, location, address, year, names: a.block('PROPERTY OWNER') }
  // DETAILS
  const b = table(await read('building', 'building.cfm', parcel), load, 'BUILDING INFORMATION')
  const land = table(await read('land', 'land.cfm', parcel), load, 'LAND INFORMATION')
  for (const [page, label] of [
    [b, 'PARCEL ID NO.'],
    [land, 'PARCEL REF NO'],
  ]) {
    if (
      page.field(label) !== id ||
      page.field('PIN') !== pin ||
      page.field('LAND USE DESC') !== use ||
      !clean(page.$('body').text()).includes('ALL VALUES DISPLAYED FOR ' + year + ' ARE SUBJECT TO CHANGE')
    )
      throw invalidSourceRecord;
  }
  if (b.field('BUILDING LOCATION ADDRESS') !== street || b.field('*** MULTIPLE IMPROVEMENTS') !== '0')
    throw invalidSourceRecord;
  const built = Number(b.field('YEAR BUILT'))
  if (!(built >= 1600 && built <= year && Number.isInteger(built))) throw invalidSourceRecord;
  property.property_type = 'Building'
  property.property_structure_built_year = built
  property.build_status = 'Improved'
  out.area = amount(b.field('HEATED AREA (S/F)'))
  out.acres = amount(land.field('MAP ACRES'))
  const l = land.row('LAND FULL VALUE (LFV) $', 1).map(amount)
  const v = b.row('* IMPROVEMENT FULL MARKET VALUE $', 1).map(amount)
  const market = amount(a.field('MARKET VALUE $')),
    assessed = amount(a.field('ASSESSED VALUE $'))
  if (l[0] + v[0] !== market || l[2] + v[1] !== assessed) throw Error('Valuation totals disagree')
  out.current = {
    tax_year: year,
    property_land_amount: l[2],
    property_building_amount: v[1],
    property_assessed_value_amount: assessed,
    property_market_value_amount: market,
  }
  // BILLS
  const entries = new Map()
  let count = 0,
    total
  for (let page = 1; page === 1 || count < total; page++) {
    const name = 'list' + page
    const { $ } = table(
      await read(name, 'Rockinghamtaxlist.cfm', {
        parcelNum: [id],
        Submit: ['Search'],
        PageNum_Recordset2: [String(page)],
      }),
      load,
      'SEARCH RESULTS',
    )
    const range = clean($('body').text()).match(/RECORDS *(\d+) *TO *(\d+) *OF *(\d+)/)
    if (
      !range ||
      Number(range[1]) !== count + 1 ||
      Number(range[3]) > 500 ||
      Number(range[3]) < 1 ||
      (total && total !== Number(range[3]))
    )
      throw Error('Incomplete result list')
    total = Number(range[3])
    for (const tr of $('tr.style16').toArray()) {
      const cells = $(tr).children('td').toArray()
      const [num, y, owner, no, , desc] = cells.map((c) => clean($(c).text()))
      const link = $(cells[8]).find('a').attr('href')
      if (
        Number(num) !== ++count ||
        !/^20\d{2}$/.test(y) ||
        !/^\d+$/.test(owner) ||
        !/^\d+$/.test(no) ||
        !desc ||
        $(cells[2]).find('a').attr('href')?.trim() !== 'account.cfm?parcelID=' + id ||
        link !== 'taxbill.cfm?ownerID=' + owner + '&billNo=' + no + '&TaxYear=' + y
      )
        throw invalidSourceRecord;
      const e = entries.get(y) || { owner, no, link, items: [], sources: new Set() }
      if (e.link !== link) throw Error('Multiple bills for one year')
      e.items.push(desc)
      e.sources.add(name)
      entries.set(y, e)
    }
    if (Number(range[2]) !== count || count < Number(range[1]) || count > total)
      throw Error('List row count mismatch')
  }
  out.taxes = []
  for (const [y, e] of entries) {
    const name = 'bill' + y
    const { $ } = table(
      await read(name, 'taxbill.cfm', { ownerID: [e.owner], billNo: [e.no], TaxYear: [y] }),
      load,
      'REAL AND PERSONAL PROPERTY TAX BILL',
    )
    const fields = $('td.Taxbill_white[width="129"]')
      .toArray()
      .map((c) => clean($(c).text()))
    const labels = $('td.smallT1')
      .toArray()
      .map((c) => clean($(c).text()))
    const values = (key) => labels.filter((v) => v.startsWith(key)).map((v) => v.slice(key.length).trim())
    const descriptions = values('ASSET DESCRIPTION:')
    if (
      fields.length !== 5 ||
      fields[0] !== y ||
      fields[1] !== e.owner ||
      fields[2] !== e.no ||
      values('PARCEL NUMBER:').join() !== id ||
      descriptions.length !== 1 ||
      values('ASSET VALUE:').length !== 1
    )
      throw invalidSourceRecord;
    const site = descriptions[0]
    // Older land bills can predate house numbering. Require the identical parcel, entire street and no unit.
    if (
      site !== street &&
      !(
        Number(y) <= built &&
        Number(y) < year &&
        !address.unit_identifier &&
        site === street.replace(/^\S+ /, '')
      )
    )
      throw invalidSourceRecord;
    const items = $('td.Taxbill_white[colspan="2"] tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .children('td')
          .toArray()
          .map((c) => clean($(c).text())),
      )
    const charges = items.filter((row) => row[0] === site)
    if (
      items.some(
        ([desc]) => /^\d+ .+ (?:ST|RD|DR|LN|CT|AVE|TR[L]?|BLVD|CIR|WAY)(?: |$)/.test(desc) && desc !== site,
      )
    )
      throw invalidSourceRecord;
    if (charges.length !== 1 || !e.items.includes(site) || !/^\$ *[\d,.]+$/.test(charges[0][1]))
      throw invalidSourceRecord;
    const asset = amount(values('ASSET VALUE:')[0])
    if (amount(fields[4]) !== asset) throw invalidSourceRecord;
    if (Number(y) === year && asset !== assessed) throw invalidSourceRecord;
    const tax = {
      tax_year: Number(y),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      yearly_tax_amount: amount(charges[0][1].replace(/^\$ */, '')),
    }
    if (Number(y) === year) Object.assign(tax, out.current)
    out.taxes.push({ name, tax, link: e.link, sources: [...e.sources] })
  }
  if (!entries.has(String(year))) throw invalidSourceRecord;
  // END
  return out
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'account')?.request.multiValueQueryString?.parcelID?.[0]
  if ([input.parcel?.parcel_identifier, input.captures.request_identifier].some((v) => v != null && v !== id))
    throw invalidSourceRecord;
  const used = new Set()
  const src = (k) => 'source_http_request_' + k
  async function read(name, path, q) {
    const req = caps.find((c) => c.name === name)?.request
    if (
      !req ||
      req.method !== 'GET' ||
      req.url !== base + path ||
      Object.keys(req.multiValueQueryString || {}).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(req.multiValueQueryString[k]) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected request ' + name)
    used.add(name)
    await writeJson(src(name), req)
    return readCapture(name)
  }
  const data = await collect(id, read, load)
  if (used.size !== caps.length) throw Error('Unexpected extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value, name = type, sources = ['account']) {
    await writeJson(name, value)
    for (const k of sources) await link(type + '_has_source_http_request', name, src(k))
    return name
  }
  await put('property', data.property)
  await put('normalized_address', data.address)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', data.location)
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Rockingham County assessment ' + id,
    original_url: base + 'account.cfm?parcelID=' + id,
  })
  await link('property_has_file', 'property', 'file')

  for (const k of ['building', 'land']) {
    await link('property_has_source_http_request', 'property', src(k))
    const file = await put(
      'file',
      { name: 'Rockingham County ' + k + ' ' + id, original_url: base + k + '.cfm?parcelID=' + id },
      'file_' + k,
      [k],
    )
    await link('property_has_file', 'property', file)
  }

  for (const { name, tax, link: path, sources } of data.taxes) {
    const current = tax.tax_year === data.year
    const key = await put('tax', tax, 'tax_' + tax.tax_year, [
      name,
      ...sources,
      ...(current ? ['account', 'building', 'land'] : []),
    ])
    await link('property_has_tax', 'property', key)
    const file = await put(
      'file',
      { name: 'Rockingham County parcel tax bill ' + id + ' ' + tax.tax_year, original_url: base + path },
      'file_' + name,
      [name],
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    await link('property_has_source_http_request', 'property', src(name))
    if (current) for (const f of ['file', 'file_land', 'file_building']) await link('tax_has_file', key, f)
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
