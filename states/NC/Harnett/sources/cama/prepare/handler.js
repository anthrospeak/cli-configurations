// Report sections from cama.harnett.org for a single parcel.
const reports = {
  c: (() => {
const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const base = 'https://cama.harnett.org/ITSPublicHT/'
function site(raw) {
  const line = clean(raw)
  const parts = /^(\S+) (.+) NC (\d{5})$/.exec(line)
  check(parts, 'Missing complete situs')
  const bits = parts[2].split(' ')
  const pre = dir.test(bits[0]) ? bits.shift() : ''
  const matches = []
  for (let i = 1; i < bits.length - 1; i++) {
    const type = bits[i]
    if (!suffixes.some((s) => s.toUpperCase() === type)) continue
    const rest = bits.slice(i + 1)
    const post = dir.test(rest[0]) ? rest.shift() : ''
    let unit = ''
    if (/^(UNIT|APT|STE|SUITE|LOT|#)$/.test(rest[0])) {
      rest.shift()
      unit = rest.shift()
      check(unit, 'Empty unit')
    } else if (rest[0]?.startsWith('#')) unit = rest.shift().slice(1)
    if (
      !rest.length ||
      rest.length > 3 ||
      /^(APT|UNIT|STE|LOT|SUITE|BLDG|BUILDING)\b/.test(rest.join(' '))
    )
      continue
    matches.push(
      address(
        parts[1],
        pre,
        bits.slice(0, i).join(' '),
        type,
        post,
        unit,
        rest.join(' '),
        parts[3],
        line,
      ),
    )
  }
  check(matches.length === 1, 'Ambiguous street or city')
  return matches[0]
}
function legend($, key) {
  const el = $('legend')
    .toArray()
    .filter((x) => clean($(x).text()) === key)
  check(el.length === 1, 'Missing or repeated ' + key)
  return clean($(el[0]).parent().find('li').text())
}
function fields($) {
  const result = {}
  for (const item of $('.info-row-label').toArray()) {
    const name = clean($(item).text()).replace(/ *:$/, '')
    const v = $(item).next('.info-row-text')
    check(!Object.hasOwn(result, name) && v.length === 1, 'Field conflict ' + name)
    result[name] = clean(v.text())
  }
  return result
}
function number(x) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(x), 'Invalid amount ' + x)
  return Number(String(x).replace(/,/g, ''))
}
function tableId(html, name) {
  const ids = [...html.matchAll(new RegExp('PopulateTable\\("' + name + '", \'{~id~:~(\\d+)~', 'g'))]
  check(ids.length === 1, 'Expected one ' + name)
  return ids[0][1]
}
async function gather(id, post, load) {
  async function rows(label, url, body, n) {
    const data = JSON.parse(await post(label, url, body))
    check(
      Array.isArray(data.rows) &&
        data.rows.length === data.numRecords &&
        data.total <= 1 &&
        data.rows.every((r) => r.cell?.length === n),
      'Incomplete table ' + label,
    )
    return data.rows
  }
  async function search(table, criteria, sort) {
    const form = await post(table.toLowerCase() + 'form', table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ...criteria,
    })
    check(
      form.includes('PopulateTable("' + (table === 'BasicSearch' ? table : 'PayTaxBills') + '"'),
      'Invalid form',
    )
    return rows(
      table.toLowerCase(),
      table + '/GetSearchTableData',
      { Page: 1, NumRows: 50, Table: table, SortBy: sort, SortOrder: 'Asc' },
      9,
    )
  }
  async function detail(label, Table, args, n) {
    return rows(
      label,
      'Base/StaticTableData/',
      { Page: 1, NumRows: null, Table, PostData: JSON.stringify(args) },
      n,
    )
  }
  const list = await search('BasicSearch', { AlternateParcelIdentifier: id }, 'AccountName1')
  check(list.length === 1, 'Expected exactly one PIN')
  const [owner, coowner, raw, land, pid, pin, y, card] = list[0].cell
  check(
    pin === id &&
      /^20\d\d$/.test(y) &&
      /^\d[\d A-Z]+$/.test(pid) &&
      list[0].id === pid + '/' + y &&
      card.includes(base + 'AppraisalCard.aspx?id=' + pid + '/' + y + "'"),
    'Map or parcel mismatch',
  )
  const html = await post('parcel', 'BasicSearch/ViewParcel', { parcelNumber: pid, taxYear: y })
  const $ = load(html),
    f = fields($)
  check(
    legend($, 'PARCEL NUMBER') === clean(pid) && legend($, 'MAP#') === id && f.ADDRESS === clean(raw),
    'Conflicting Harnett property',
  )
  const addr = site(raw),
    legal = legend($, 'LEGAL DESCRIPTION'),
    zoning = legend($, 'LOCAL ZONING'),
    township = legend($, 'TOWNSHIP')
  const property = {
    parcel_identifier: id,
    property_type: number(f.BUILDING) > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (number(f.BUILDING) > 0) property.build_status = 'Improved'
  if (zoning && !bad.test(zoning)) property.zoning = zoning
  const prid = tableId(html, 'SalesData')
  check(html.includes('AppraisalCard.aspx?prid=' + prid + "'"), 'Wrong property card')
  const result = { addr, property, township, prid }
  const blank = { monthly_tax_amount: null, period_start_date: null, period_end_date: null }
  result.current = {
    ...blank,
    tax_year: +y,
    property_building_amount: number(f.BUILDING),
    property_land_amount: number(f.LAND),
    property_market_value_amount: number(f.MARKET),
    property_assessed_value_amount: number(f.ASSESSED),
  }
  check(
    number(f.BUILDING) + number(f.OBXF) + number(f.LAND) === number(f.MARKET) &&
      number(f.MARKET) - number(f.DEFERRED) === number(f.ASSESSED),
    'Assessment imbalance',
  )
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(f['DEED DATE'])
  const book = /^(\d+) \/ (\d+)$/.exec(f['DEED BOOK/PAGE'])
  check(date && book && +book[1] && +book[2], 'Missing deed reference')
  const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
  check(
    day > '1900-01-01' &&
      day !== '1970-01-01' &&
      date[3] <= y &&
      new Date(day).toISOString().slice(0, 10) === day,
    'Invalid deed date',
  )
  const sales = await detail('sales', 'SalesData', { id: prid }, 9)
  const latest = sales.map((r) => r.cell).filter((c) => c[1] === book[1] && c[2] === book[2])
  check(
    latest.length === 1 && +latest[0][3] === +date[1] && latest[0][4] === date[3],
    'Conflicting transfer history',
  )
  // Earlier rows only specify month and year. Do not fabricate a day.
  result.sale = { ownership_transfer_date: day }
  const c = latest[0]
  if (
    c[6] === 'Qualified' &&
    c[7] === 'Improved' &&
    c[5] === 'WD' &&
    number(c[8]) > 0 &&
    /^(L|LOT)#\w+ /.test(legal) &&
    !/[&+]|\b(?:MULTI|MULTIPLE|PARCELS|LOTS|TRACTS|BULK|COMBINED|VARIOUS|AND)\b/.test(legal)
  )
    result.sale.purchase_price_amount = number(c[8])

  result.deed = { book: book[1], page: book[2] }
  if (c[5] === 'WD') result.deed.deed_type = 'Warranty Deed'
  const acres = /^([0-9,.]+) AC$/.exec(land)
  if (acres) {
    check(f['LAND (UNITS/TYPE)'] === acres[1] + ' ACRES', 'Land conflict')
    result.acres = number(acres[1])
  }
  result.owners = [owner, coowner]
  return result
}
async function acquireParcel({ input, params, tools }) {
  await gather(
    select(input, params),
    async (name, path, json) => {
      const res = await tools.http.request({ url: base + path, method: 'POST', json })
      check(res.status === 200, 'HTTP ' + res.status + ' for ' + name)
      await tools.capture.save(name, res)
      return res.text()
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
const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const base = 'https://cama.harnett.org/ITSPublicHT/'
function site(raw) {
  const line = clean(raw)
  const parts = /^(\S+) (.+) NC (\d{5})$/.exec(line)
  check(parts, 'Missing complete situs')
  const bits = parts[2].split(' ')
  const pre = dir.test(bits[0]) ? bits.shift() : ''
  const matches = []
  for (let i = 1; i < bits.length - 1; i++) {
    const type = bits[i]
    if (!suffixes.some((s) => s.toUpperCase() === type)) continue
    const rest = bits.slice(i + 1)
    const post = dir.test(rest[0]) ? rest.shift() : ''
    let unit = ''
    if (/^(UNIT|APT|STE|SUITE|LOT|#)$/.test(rest[0])) {
      rest.shift()
      unit = rest.shift()
      check(unit, 'Empty unit')
    } else if (rest[0]?.startsWith('#')) unit = rest.shift().slice(1)
    if (
      !rest.length ||
      rest.length > 3 ||
      /^(APT|UNIT|STE|LOT|SUITE|BLDG|BUILDING)\b/.test(rest.join(' '))
    )
      continue
    matches.push(
      address(
        parts[1],
        pre,
        bits.slice(0, i).join(' '),
        type,
        post,
        unit,
        rest.join(' '),
        parts[3],
        line,
      ),
    )
  }
  check(matches.length === 1, 'Ambiguous street or city')
  return matches[0]
}
function legend($, key) {
  const el = $('legend')
    .toArray()
    .filter((x) => clean($(x).text()) === key)
  check(el.length === 1, 'Missing or repeated ' + key)
  return clean($(el[0]).parent().find('li').text())
}
function fields($) {
  const result = {}
  for (const item of $('.info-row-label').toArray()) {
    const name = clean($(item).text()).replace(/ *:$/, '')
    const v = $(item).next('.info-row-text')
    check(!Object.hasOwn(result, name) && v.length === 1, 'Field conflict ' + name)
    result[name] = clean(v.text())
  }
  return result
}
function number(x) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(x), 'Invalid amount ' + x)
  return Number(String(x).replace(/,/g, ''))
}
function tableId(html, name) {
  const ids = [...html.matchAll(new RegExp('PopulateTable\\("' + name + '", \'{~id~:~(\\d+)~', 'g'))]
  check(ids.length === 1, 'Expected one ' + name)
  return ids[0][1]
}
async function gather(id, post, load) {
  async function rows(label, url, body, n) {
    const data = JSON.parse(await post(label, url, body))
    check(
      Array.isArray(data.rows) &&
        data.rows.length === data.numRecords &&
        data.total <= 1 &&
        data.rows.every((r) => r.cell?.length === n),
      'Incomplete table ' + label,
    )
    return data.rows
  }
  async function search(table, criteria, sort) {
    const form = await post(table.toLowerCase() + 'form', table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ...criteria,
    })
    check(
      form.includes('PopulateTable("' + (table === 'BasicSearch' ? table : 'PayTaxBills') + '"'),
      'Invalid form',
    )
    return rows(
      table.toLowerCase(),
      table + '/GetSearchTableData',
      { Page: 1, NumRows: 50, Table: table, SortBy: sort, SortOrder: 'Asc' },
      9,
    )
  }
  async function detail(label, Table, args, n) {
    return rows(
      label,
      'Base/StaticTableData/',
      { Page: 1, NumRows: null, Table, PostData: JSON.stringify(args) },
      n,
    )
  }
  const list = await search('BasicSearch', { AlternateParcelIdentifier: id }, 'AccountName1')
  check(list.length === 1, 'Expected exactly one PIN')
  const [owner, coowner, raw, land, pid, pin, y, card] = list[0].cell
  check(
    pin === id &&
      /^20\d\d$/.test(y) &&
      /^\d[\d A-Z]+$/.test(pid) &&
      list[0].id === pid + '/' + y &&
      card.includes(base + 'AppraisalCard.aspx?id=' + pid + '/' + y + "'"),
    'Map or parcel mismatch',
  )
  const html = await post('parcel', 'BasicSearch/ViewParcel', { parcelNumber: pid, taxYear: y })
  const $ = load(html),
    f = fields($)
  check(
    legend($, 'PARCEL NUMBER') === clean(pid) && legend($, 'MAP#') === id && f.ADDRESS === clean(raw),
    'Conflicting Harnett property',
  )
  const addr = site(raw),
    legal = legend($, 'LEGAL DESCRIPTION'),
    zoning = legend($, 'LOCAL ZONING'),
    township = legend($, 'TOWNSHIP')
  const property = {
    parcel_identifier: id,
    property_type: number(f.BUILDING) > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (number(f.BUILDING) > 0) property.build_status = 'Improved'
  if (zoning && !bad.test(zoning)) property.zoning = zoning
  const prid = tableId(html, 'SalesData')
  check(html.includes('AppraisalCard.aspx?prid=' + prid + "'"), 'Wrong property card')
  const result = { addr, property, township, prid }
  const blank = { monthly_tax_amount: null, period_start_date: null, period_end_date: null }
  result.current = {
    ...blank,
    tax_year: +y,
    property_building_amount: number(f.BUILDING),
    property_land_amount: number(f.LAND),
    property_market_value_amount: number(f.MARKET),
    property_assessed_value_amount: number(f.ASSESSED),
  }
  check(
    number(f.BUILDING) + number(f.OBXF) + number(f.LAND) === number(f.MARKET) &&
      number(f.MARKET) - number(f.DEFERRED) === number(f.ASSESSED),
    'Assessment imbalance',
  )
  const bills = await search('TaxBillSearch', { ParcelNumber: pid }, 'TaxYear')
  const years = new Set([y])
  result.history = []
  for (const row of bills) {
    const [year, no, account, , levy, , prior, desc, addrText] = row.cell
    // The portal performs a prefix search. Keep exact parcel and map identifiers only.
    const [parcel, map] = String(desc || '').split('<br/>')
    const samePin = [id, id.replace(/\D/g, '')].includes(map)
    if (parcel !== pid && !samePin) continue
    check(
      parcel === pid &&
        samePin &&
        desc === pid + '<br/>' + map &&
        (!addrText || clean(addrText) === clean(raw)) &&
        /^20\d\d$/.test(year) &&
        /^\d+$/.test(no) &&
        row.id === year + '/' + no,
      'Conflicting tax bill ' + year,
    )
    if (prior) continue
    check(!years.has(year) && year < y, 'Duplicate tax year ' + year)
    years.add(year)
    const page = await post('bill' + year, 'TaxBillSearch/ViewTaxBill', {
      taxYear: year,
      billNumber: no,
    })
    const fieldsBill = fields(load(page))
    check(
      fieldsBill['PARCEL NUMBER'] === clean(pid) &&
        fieldsBill['MAP#'] === map &&
        fieldsBill['YEAR-BILL NUMBER'] === year + '-' + no &&
        fieldsBill['ACCOUNT NUMBER'] === account,
      'Bill detail conflict ' + year,
    )
    const charges = await detail(
      'charges' + year,
      'TaxDistrictsData',
      { id: tableId(page, 'TaxDistrictsData'), billedbycounty: 'true' },
      7,
    )
    result.history.push({ year, fieldsBill, charges, levy })
  }

  return result
}
async function acquireParcel({ input, params, tools }) {
  await gather(
    select(input, params),
    async (name, path, json) => {
      const res = await tools.http.request({ url: base + path, method: 'POST', json })
      check(res.status === 200, 'HTTP ' + res.status + ' for ' + name)
      await tools.capture.save(name, res)
      return res.text()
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
