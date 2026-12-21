// Report sections from tax.granvillecounty.org for a single parcel.
const reports = {
  c: (() => {
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{12}$/
const missing =
  /\b(?:UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Granville situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Granville',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const base = 'http://tax.granvillecounty.org/ITSPublic/'
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
function fields($) {
  const out = {}
  for (const el of $('.info-row-label').toArray()) {
    const label = clean($(el).text()).replace(/ *:$/, '')
    const value = $(el).next('.info-row-text')
    check(!Object.hasOwn(out, label) && value.length === 1, 'Conflicting field ' + label)
    out[label] = clean(value.text())
  }
  return out
}
function num(v) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v), 'Invalid number ' + v)
  return Number(v.replace(/,/g, ''))
}
function rows(data, n) {
  check(
    Array.isArray(data.rows) &&
      data.numRecords === data.rows.length &&
      data.total <= 1 &&
      data.rows.every((r) => r.cell?.length === n),
    'Unexpected or incomplete table',
  )
  return data.rows
}
function tableId(html, table) {
  const hits = [...html.matchAll(new RegExp('PopulateTable\\("' + table + '", \'\\{~id~:~(\\d+)~', 'g'))]
  check(hits.length === 1, 'Missing or repeated ' + table)
  return hits[0][1]
}
async function gather(id, post, load) {
  async function table(name, Table, params, n) {
    const data = JSON.parse(
      await post(name, 'Base/StaticTableData/', {
        Page: 1,
        NumRows: null,
        Table,
        PostData: JSON.stringify(params),
      }),
    )
    return rows(data, n)
  }
  async function search(Table, sort) {
    const html = await post(Table.toLowerCase() + 'form', Table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ParcelNumber: id,
    })
    check(html.includes('PopulateTable("' + Table + '"'), 'Unexpected search page')
    const data = JSON.parse(
      await post(Table.toLowerCase(), Table + '/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table,
        SortBy: sort,
        SortOrder: 'Asc',
      }),
    )
    return rows(data, Table === 'RealEstateSearch' ? 10 : 9)
  }
  const list = await search('RealEstateSearch', 'AccountName1')
  check(list.length === 1, 'Expected one Granville parcel')
  const [pin, year, count, site, account, owner, coowner, , legal, alt] = list[0].cell
  check(
    pin === id && /^20\d\d$/.test(year) && list[0].id === id + '/' + year && /^\d+$/.test(count),
    'Mismatched parcel or year',
  )
  const query = { parcelNumber: id, taxYear: year }
  const html = await post('parcel', 'RealEstateSearch/ViewParcel', query)
  const info = fields(load(html))
  for (const [k, v] of Object.entries({
    'PARCEL NUMBER': id,
    ADDRESS: site,
    'ACCOUNT NUMBER': account,
    'OWNER NAME 1': owner,
    'OWNER NAME 2': coowner,
    'LEGAL DESCRIPTION': legal,
    'ALTERNATE PARCEL IDENTIFIER': alt,
  })) {
    check(info[k] === clean(v), 'Mismatched ' + k)
  }
  const address = street(site)
  const prop = {
    parcel_identifier: id,
    property_type: +count ? 'Building' : 'LandParcel',
    property_legal_description_text: info['LEGAL DESCRIPTION'] || null,
  }
  if (+count) prop.build_status = 'Improved'
  const prid = tableId(html, 'SalesData')
  check(
    html.includes('AppraisalCard.aspx?prid=' + prid + "'") &&
      html.includes('ParcelProfileEntry.aspx?parcel=' + id + '"'),
    'Conflicting parcel links',
  )
  const result = { id, year, info, address, prop, prid }
  const value = {
    tax_year: +year,
    property_building_amount: num(info.BUILDING),
    property_land_amount: num(info.LAND),
    property_market_value_amount: num(info.MARKET),
    property_assessed_value_amount: num(info.ASSESSED),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  check(
    value.property_building_amount + value.property_land_amount + num(info.OBXF) ===
      value.property_market_value_amount &&
      value.property_market_value_amount - num(info.DEFERRED) === value.property_assessed_value_amount,
    'Assessment imbalance',
  )
  result.value = value

  const basic = await post('deedinfo', 'BasicSearch/ViewParcel', query)
  const $ = load(basic)
  const values = fields($)
  const parcelRows = $('legend')
    .toArray()
    .filter((el) => clean($(el).text()) === 'PARCEL NUMBER')
  check(
    parcelRows.length === 1 &&
      clean($(parcelRows[0]).parent().find('li').text()) === id &&
      values.ADDRESS === info.ADDRESS &&
      tableId(basic, 'SalesData') === prid,
    'Conflicting deed parcel',
  )
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(values['DEED DATE'])
  const ref = /^(\d+) \/ (\d+)$/.exec(values['DEED BOOK/PAGE'])
  check(date && ref && +ref[1] && +ref[2], 'Missing deed date or book/page')
  const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
  check(
    day > '1900-01-01' && +date[3] <= +year && new Date(day).toISOString().slice(0, 10) === day,
    'Invalid transfer date',
  )
  const sales = await table('sales', 'SalesData', { id: prid }, 9)
  const latest = sales.filter(({ cell: c }) => c[1] === ref[1] && c[2] === ref[2])
  check(
    latest.length &&
      latest.every(
        ({ cell: c }) =>
          +c[3] === +date[1] &&
          c[4] === date[3] &&
          JSON.stringify(c.slice(1)) === JSON.stringify(latest[0].cell.slice(1)),
      ),
    'Inconsistent deed history',
  )
  // Earlier transfers have no day. Only one qualified, improved entry with
  // a positive parcel price is eligible. Duplicate or bulk prices stay in evidence.
  const row = latest[0].cell
  const sale = { ownership_transfer_date: day }
  if (
    latest.length === 1 &&
    row[6] === 'Qualified' &&
    row[7] === 'Improved' &&
    row[8] &&
    num(row[8]) > 0 &&
    !/\b(?:MULTI|MULTIPLE|PARCELS|LOTS|TRACTS|BULK|COMBINED)\b|&|\+/.test(clean(legal) + ' ' + clean(row[5]))
  )
    sale.purchase_price_amount = num(row[8])
  Object.assign(result, { sale, deed: { book: ref[1], page: ref[2] } })

  const buildings = +count ? await table('buildings', 'BuildingData', { id: prid }, 16) : []
  check(
    buildings.length === +count &&
      buildings.reduce((n, b) => n + num(b.cell[6]), 0) === value.property_building_amount,
    'Building count or valuation mismatch',
  )
  const seen = new Set()
  for (const b of buildings) {
    const [bid, parent] = b.id.split('-')
    check(
      /^\d+$/.test(bid) &&
        parent === prid &&
        !seen.has(bid) &&
        (!clean(b.cell[8]) || clean(b.cell[8]) === info.ADDRESS),
      'Conflicting building',
    )
    seen.add(bid)
    const q = { id: prid, bid }
    b.areas = await table('areas' + bid, 'BuildingSubareasData', q, 6)
    b.parts = await table('parts' + bid, 'BuildingStructuralElementsData', q, 4)
    b.bid = bid
  }
  result.buildings = buildings
  const loc = await table('locationcodes', 'LocationCodeData', { id: prid }, 3)
  result.twp = loc.find((r) => r.cell[0] === 'Twp')?.cell[2] || null

  return result
}
async function acquireParcel({ input, params, tools }) {
  check(
    Object.keys(params || {}).length === 0 &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      typeof input.parcel_id === 'string' &&
      parcelPattern.test(input.parcel_id),
    'Only Granville parcel_id accepted',
  )
  await gather(
    input.parcel_id,
    async (name, path, json) => {
      const response = await tools.http.request({ url: base + path, method: 'POST', json })
      check(response.status === 200, 'HTTP ' + response.status + ' for ' + name)
      await tools.capture.save(name, response)
      return response.text()
    },
    tools.cheerio.load,
  )
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  t: (() => {
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{12}$/
const missing =
  /\b(?:UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Granville situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Granville',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const base = 'http://tax.granvillecounty.org/ITSPublic/'
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
function fields($) {
  const out = {}
  for (const el of $('.info-row-label').toArray()) {
    const label = clean($(el).text()).replace(/ *:$/, '')
    const value = $(el).next('.info-row-text')
    check(!Object.hasOwn(out, label) && value.length === 1, 'Conflicting field ' + label)
    out[label] = clean(value.text())
  }
  return out
}
function num(v) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v), 'Invalid number ' + v)
  return Number(v.replace(/,/g, ''))
}
function rows(data, n) {
  check(
    Array.isArray(data.rows) &&
      data.numRecords === data.rows.length &&
      data.total <= 1 &&
      data.rows.every((r) => r.cell?.length === n),
    'Unexpected or incomplete table',
  )
  return data.rows
}
function tableId(html, table) {
  const hits = [...html.matchAll(new RegExp('PopulateTable\\("' + table + '", \'\\{~id~:~(\\d+)~', 'g'))]
  check(hits.length === 1, 'Missing or repeated ' + table)
  return hits[0][1]
}
async function gather(id, post, load) {
  async function table(name, Table, params, n) {
    const data = JSON.parse(
      await post(name, 'Base/StaticTableData/', {
        Page: 1,
        NumRows: null,
        Table,
        PostData: JSON.stringify(params),
      }),
    )
    return rows(data, n)
  }
  async function search(Table, sort) {
    const html = await post(Table.toLowerCase() + 'form', Table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ParcelNumber: id,
    })
    check(
      html.includes('PopulateTable("' + (Table === 'TaxBillSearch' ? 'PayTaxBills' : Table) + '"'),
      'Unexpected search page',
    )
    const data = JSON.parse(
      await post(Table.toLowerCase(), Table + '/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table,
        SortBy: sort,
        SortOrder: 'Asc',
      }),
    )
    return rows(data, Table === 'RealEstateSearch' ? 10 : 9)
  }
  const list = await search('RealEstateSearch', 'AccountName1')
  check(list.length === 1, 'Expected one Granville parcel')
  const [pin, year, count, site, account, owner, coowner, , legal, alt] = list[0].cell
  check(
    pin === id && /^20\d\d$/.test(year) && list[0].id === id + '/' + year && /^\d+$/.test(count),
    'Mismatched parcel or year',
  )
  const query = { parcelNumber: id, taxYear: year }
  const html = await post('parcel', 'RealEstateSearch/ViewParcel', query)
  const info = fields(load(html))
  for (const [k, v] of Object.entries({
    'PARCEL NUMBER': id,
    ADDRESS: site,
    'ACCOUNT NUMBER': account,
    'OWNER NAME 1': owner,
    'OWNER NAME 2': coowner,
    'LEGAL DESCRIPTION': legal,
    'ALTERNATE PARCEL IDENTIFIER': alt,
  })) {
    check(info[k] === clean(v), 'Mismatched ' + k)
  }
  const address = street(site)
  const prop = {
    parcel_identifier: id,
    property_type: +count ? 'Building' : 'LandParcel',
    property_legal_description_text: info['LEGAL DESCRIPTION'] || null,
  }
  if (+count) prop.build_status = 'Improved'
  const prid = tableId(html, 'SalesData')
  check(
    html.includes('AppraisalCard.aspx?prid=' + prid + "'") &&
      html.includes('ParcelProfileEntry.aspx?parcel=' + id + '"'),
    'Conflicting parcel links',
  )
  const result = { id, year, info, address, prop, prid }
  const value = {
    tax_year: +year,
    property_building_amount: num(info.BUILDING),
    property_land_amount: num(info.LAND),
    property_market_value_amount: num(info.MARKET),
    property_assessed_value_amount: num(info.ASSESSED),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  check(
    value.property_building_amount + value.property_land_amount + num(info.OBXF) ===
      value.property_market_value_amount &&
      value.property_market_value_amount - num(info.DEFERRED) === value.property_assessed_value_amount,
    'Assessment imbalance',
  )
  result.value = value

  const bills = await search('TaxBillSearch', 'TaxYear')
  const annual = []
  const seen = new Set()
  for (const { id: key, cell: c } of bills) {
    const [y, no, acct, , levy, , prior, parcel] = c
    check(
      /^20\d\d$/.test(y) &&
        /^\d+$/.test(no) &&
        key === y + '/' + no &&
        [id + '<br/>', id + '<br/>' + alt].includes(parcel),
      'Wrong tax bill',
    )
    // Back taxes appear as extra bills marked with the discovery year.
    if (prior) continue
    check(!seen.has(y), 'Ambiguous regular bill year')
    seen.add(y)
    const text = await post('bill' + y, 'TaxBillSearch/ViewTaxBill', { taxYear: y, billNumber: no })
    const f = fields(load(text))
    check(
      f['PARCEL NUMBER'] === id &&
        f['ACCOUNT NUMBER'] === acct &&
        f['YEAR-BILL NUMBER'] === y + '-' + no &&
        (!f['ALTERNATE PARCEL IDENTIFIER'] || f['ALTERNATE PARCEL IDENTIFIER'] === alt),
      'Conflicting bill detail ' + y,
    )
    const charges = await table(
      'charges' + y,
      'TaxDistrictsData',
      { id: tableId(text, 'TaxDistrictsData'), billedbycounty: 'true' },
      7,
    )
    annual.push({ y, f, charges, levy })
  }
  result.annual = annual

  return result
}
async function acquireParcel({ input, params, tools }) {
  check(
    Object.keys(params || {}).length === 0 &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      typeof input.parcel_id === 'string' &&
      parcelPattern.test(input.parcel_id),
    'Only Granville parcel_id accepted',
  )
  await gather(
    input.parcel_id,
    async (name, path, json) => {
      const response = await tools.http.request({ url: base + path, method: 'POST', json })
      check(response.status === 200, 'HTTP ' + response.status + ' for ' + name)
      await tools.capture.save(name, response)
      return response.text()
    },
    tools.cheerio.load,
  )
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
