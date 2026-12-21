// Report sections from sc-beaufort.publicaccessnow.com for a single parcel.
const reports = {
  c: (() => {
// Beaufort County Public Access. Public DNN module numbers identify the
// published tables on the Real Estate Search, Detail and Bill Detail tabs.
const origin = 'https://sc-beaufort.publicaccessnow.com'
const pinPattern =
  /^[RMT]\d{3} [A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{4} [A-Z0-9]{4}$/
const clean = (x) =>
  typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
const upper = (x) => clean(x).toUpperCase()
function check(b, message) {
  if (!b) throw Error(message)
}
const modules = {
  summary: '662',
  land: '735',
  improvements: '659',
  transfers: '657',
  assessment: '747',
  values: '658',
}
const columns = {
  land: 'LandLineNumber|Land Type|Acres|EffFrontage|EffDepth',
  improvements: 'Bldg|Code|Description|Year|Units|Unit Type',
  transfers:
    'pxfer_date|owner1|TfrType_desc|deed_book|deed_page|deed_type|consideration',
  assessment: 'pValueDescr|pDisplayValue|cValueDescr|cDisplayValue',
  values:
    'EffectiveYear|ChangeReasonDesc|land_assess|imp_assess|TotalAssessedValue',
}
function search(pin) {
  return {
    url: origin + '/DesktopModules/QuickSearch/API/Module/GetData',
    method: 'POST',
    headers: {
      TabId: '122',
      ModuleId: '649',
      'content-type': 'application/json',
    },
    json: { keywords: pin, page: 1 },
  }
}
function detail(key, pin, alternate, bill) {
  const route =
    key === 'summary'
      ? 'AccountSummary/AccountSummary'
      : key === 'balance'
        ? 'PaymentBill/Bill'
        : 'DataDisplay/DataSources'
  const args = { p: [pin], a: [String(alternate)] }
  if (bill) Object.assign(args, { y: [bill.y], n: [bill.n], b: [bill.b] })
  if (route.startsWith('DataDisplay'))
    Object.assign(args, { itemsPerPage: ['500'], page: ['1'] })
  return {
    url: origin + '/API/' + route + '/GetData',
    method: 'GET',
    headers: {
      TabId: bill ? '50' : '124',
      ModuleId: bill ? '469' : modules[key],
    },
    multiValueQueryString: args,
  }
}
function one(d, pin) {
  const i = d.items?.[0],
    f = i?.fields
  check(
    pinPattern.test(pin) &&
      d.total === 1 &&
      d.items.length === 1 &&
      f?.TotalItems === 1 &&
      i.quickSearchKey === pin &&
      f.PrimaryKey === pin &&
      Number.isSafeInteger(f.AlternateKey) &&
      f.AlternateKey > 0 &&
      /^[0-9]+$/.test(f.AIN) &&
      clean(f.Situs),
    'Missing or ambiguous Beaufort PIN or situs',
  )
  return f
}
function summary(d) {
  const fields = {}
  for (const g of d.summaryData)
    for (const c of g.columnData) {
      const key = c.name.text
      check(!Object.hasOwn(fields, key), 'Duplicate account field')
      fields[key] = clean(c.value.text)
    }
  return fields
}
const placeholder =
  /\b(?:NONE|UNASSIGNED|TBD|TBA|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNKNOWN|MISSING|UNAVAILABLE|UNNAMED|UNDEFINED|REDACTED|INVALID|NULL|VACANT|UNINCORPORATED|VARIOUS|MULTIPLE|P O BOX|PO BOX|BOX|TEST|UNK|NA|DUMMY|TBD|PENDING)\b/
function address(f, s) {
  const line = upper(s['Property Address']),
    site = upper(f.Situs)
  check(
    f.PrimaryKey === s['Property ID'] &&
      s.AIN === f.AIN &&
      site.startsWith(line + ' ') &&
      !placeholder.test(site),
    'Conflicting PIN, AIN or property address',
  )
  const locality =
    /^(?:([A-Z][A-Z '-]+) )?SC (299(?!00)\d\d)(?:-(\d{4}))?$/.exec(
      site.slice(line.length + 1),
    )
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  check(
    locality &&
      m &&
      !/^9{5,}$/.test(m[1]) &&
      !/^0+$/.test(m[3]) &&
      !/\b(?:AND|UNIT|STE|BLDG|APT|LOT|SUITE|SPACE|BUILDING)\b/.test(
        site.slice(line.length),
      ),
    'Incomplete or ambiguous property address',
  )
  const words = m[2].split(' '),
    dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Ct Dr Rd Ln Way Trl Pkwy Nck Bnd Path Pl Blvd Sq Ter Cir Pt Hwy Aly Run Loop Walk Cv Trce Hbr Xing Ext Ridge Rdg Lndg Grv'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null,
    name = words.join(' ')
  check(
    suffix &&
      /^[A-Z][A-Z '-]*$/.test(name) &&
      !/\b(AND|OR|UNIT|LOT|APT|SUITE|STE|BLDG|BUILDING|SPACE|BOX|CT|LN|RD|ST|DR|NCK)\b/.test(
        name,
      ),
    'Unsupported street',
  )
  const legal = upper(f.LegalDescription)
  const unit = /^UNIT ([A-Z0-9-]+) /.exec(legal)?.[1]
  if (unit && m[3]) check(unit === m[3], 'Unit conflict')
  if (!m[3] && /CONDOMINIUM|CONDO\b/.test(upper(s['Property Class'])))
    check(
      unit && !/^0+$/.test(unit) && !/^UNIT \S+ (?:AND|&|THRU|TO) /.test(legal),
      'Ambiguous condominium unit',
    )
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier:
      m[3] ||
      (/CONDOMINIUM|CONDO\b/.test(upper(s['Property Class'])) ? unit : null),
    city_name: locality[1] || null,
    state_code: 'SC',
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
    route_number: null,
    county_name: 'Beaufort',
    country_code: 'US',
  }
}
function table(key, d) {
  const fields = columns[key].split('|'),
    rows = []
  check(
    d.headers.map((h) => h.column).join('|') === columns[key],
    'Unexpected ' + key + ' headers',
  )
  for (const g of d.groups) {
    check(!g.groups?.length, 'Nested ' + key)
    for (const r of g.rows) {
      check(
        r.values.length === fields.length &&
          r.values.every(
            (v, i) =>
              v.column === fields[i] &&
              !v.isReplacedWithCustomValue &&
              typeof v.value === 'string',
          ),
        'Unexpected ' + key + ' cells',
      )
      const row = Object.fromEntries(
        r.values.map((v) => [v.column, v.value.trim()]),
      )
      if (key === 'payments') row.href = r.values[0].hyperlink
      rows.push(row)
    }
  }
  check(rows.length === d.totalItems, 'Truncated ' + key)
  return rows
}
async function acquireParcel({ input, params, tools, ...other }) {
  const pin = input?.parcel_id
  check(
    typeof pin === 'string' &&
      pinPattern.test(pin) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length &&
      !Object.keys(other).length,
    'Expected only a Beaufort parcel_id string',
  )
  async function read(key, request) {
    const response = await tools.http.request(request)
    check(response.status === 200, key + ' HTTP ' + response.status)
    const d = response.json()
    await tools.capture.save(key, response)
    return d
  }
  const data = { search: one(await read('search', search(pin)), pin) }
  for (const key of Object.keys(modules)) {
    const d = await read(key, detail(key, pin, data.search.AlternateKey))
    data[key] =
      key === 'summary' ? summary(d) : key === 'balance' ? d : table(key, d)
    if (key === 'summary') address(data.search, data.summary)
  }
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
// Beaufort County Public Access. Public DNN module numbers identify the
// published tables on the Real Estate Search, Detail and Bill Detail tabs.
const origin = 'https://sc-beaufort.publicaccessnow.com'
const pinPattern =
  /^[RMT]\d{3} [A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{4} [A-Z0-9]{4}$/
const clean = (x) =>
  typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
const upper = (x) => clean(x).toUpperCase()
function check(b, message) {
  if (!b) throw Error(message)
}
const modules = {
  summary: '662',
  assessment: '747',
  values: '658',
  payments: '592',
  balance: '464',
}
const columns = {
  assessment: 'pValueDescr|pDisplayValue|cValueDescr|cDisplayValue',
  values:
    'EffectiveYear|ChangeReasonDesc|land_assess|imp_assess|TotalAssessedValue',
  payments: 'TaxYear|BillNumber|BusDate|ReceiptNumber|ReceiptAmount',
  funds:
    'TAFDescr|AssessedValue|ExemptionValue|TaxableValue|NetRate|GrossTaxAmount|CreditAmount|NetTaxAmount',
}
function search(pin) {
  return {
    url: origin + '/DesktopModules/QuickSearch/API/Module/GetData',
    method: 'POST',
    headers: {
      TabId: '122',
      ModuleId: '649',
      'content-type': 'application/json',
    },
    json: { keywords: pin, page: 1 },
  }
}
function detail(key, pin, alternate, bill) {
  const route =
    key === 'summary'
      ? 'AccountSummary/AccountSummary'
      : key === 'balance'
        ? 'PaymentBill/Bill'
        : 'DataDisplay/DataSources'
  const args = { p: [pin], a: [String(alternate)] }
  if (bill) Object.assign(args, { y: [bill.y], n: [bill.n], b: [bill.b] })
  if (route.startsWith('DataDisplay'))
    Object.assign(args, { itemsPerPage: ['500'], page: ['1'] })
  return {
    url: origin + '/API/' + route + '/GetData',
    method: 'GET',
    headers: {
      TabId: bill ? '50' : '124',
      ModuleId: bill ? '469' : modules[key],
    },
    multiValueQueryString: args,
  }
}
function one(d, pin) {
  const i = d.items?.[0],
    f = i?.fields
  check(
    pinPattern.test(pin) &&
      d.total === 1 &&
      d.items.length === 1 &&
      f?.TotalItems === 1 &&
      i.quickSearchKey === pin &&
      f.PrimaryKey === pin &&
      Number.isSafeInteger(f.AlternateKey) &&
      f.AlternateKey > 0 &&
      /^[0-9]+$/.test(f.AIN) &&
      clean(f.Situs),
    'Missing or ambiguous Beaufort PIN or situs',
  )
  return f
}
function summary(d) {
  const fields = {}
  for (const g of d.summaryData)
    for (const c of g.columnData) {
      const key = c.name.text
      check(!Object.hasOwn(fields, key), 'Duplicate account field')
      fields[key] = clean(c.value.text)
    }
  return fields
}
const placeholder =
  /\b(?:NONE|UNASSIGNED|TBD|TBA|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNKNOWN|MISSING|UNAVAILABLE|UNNAMED|UNDEFINED|REDACTED|INVALID|NULL|VACANT|UNINCORPORATED|VARIOUS|MULTIPLE|P O BOX|PO BOX|BOX|TEST|UNK|NA|DUMMY|TBD|PENDING)\b/
function address(f, s) {
  const line = upper(s['Property Address']),
    site = upper(f.Situs)
  check(
    f.PrimaryKey === s['Property ID'] &&
      s.AIN === f.AIN &&
      site.startsWith(line + ' ') &&
      !placeholder.test(site),
    'Conflicting PIN, AIN or property address',
  )
  const locality =
    /^(?:([A-Z][A-Z '-]+) )?SC (299(?!00)\d\d)(?:-(\d{4}))?$/.exec(
      site.slice(line.length + 1),
    )
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  check(
    locality &&
      m &&
      !/^9{5,}$/.test(m[1]) &&
      !/^0+$/.test(m[3]) &&
      !/\b(?:AND|UNIT|STE|BLDG|APT|LOT|SUITE|SPACE|BUILDING)\b/.test(
        site.slice(line.length),
      ),
    'Incomplete or ambiguous property address',
  )
  const words = m[2].split(' '),
    dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Ct Dr Rd Ln Way Trl Pkwy Nck Bnd Path Pl Blvd Sq Ter Cir Pt Hwy Aly Run Loop Walk Cv Trce Hbr Xing Ext Ridge Rdg Lndg Grv'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null,
    name = words.join(' ')
  check(
    suffix &&
      /^[A-Z][A-Z '-]*$/.test(name) &&
      !/\b(AND|OR|UNIT|LOT|APT|SUITE|STE|BLDG|BUILDING|SPACE|BOX|CT|LN|RD|ST|DR|NCK)\b/.test(
        name,
      ),
    'Unsupported street',
  )
  const legal = upper(f.LegalDescription)
  const unit = /^UNIT ([A-Z0-9-]+) /.exec(legal)?.[1]
  if (unit && m[3]) check(unit === m[3], 'Unit conflict')
  if (!m[3] && /CONDOMINIUM|CONDO\b/.test(upper(s['Property Class'])))
    check(
      unit && !/^0+$/.test(unit) && !/^UNIT \S+ (?:AND|&|THRU|TO) /.test(legal),
      'Ambiguous condominium unit',
    )
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier:
      m[3] ||
      (/CONDOMINIUM|CONDO\b/.test(upper(s['Property Class'])) ? unit : null),
    city_name: locality[1] || null,
    state_code: 'SC',
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
    route_number: null,
    county_name: 'Beaufort',
    country_code: 'US',
  }
}
function table(key, d) {
  const fields = columns[key].split('|'),
    rows = []
  check(
    d.headers.map((h) => h.column).join('|') === columns[key],
    'Unexpected ' + key + ' headers',
  )
  for (const g of d.groups) {
    check(!g.groups?.length, 'Nested ' + key)
    for (const r of g.rows) {
      check(
        r.values.length === fields.length &&
          r.values.every(
            (v, i) =>
              v.column === fields[i] &&
              (!v.isReplacedWithCustomValue ||
                (key === 'funds' &&
                  v.column === 'NetRate' &&
                  v.value === '')) &&
              typeof v.value === 'string',
          ),
        'Unexpected ' + key + ' cells',
      )
      const row = Object.fromEntries(
        r.values.map((v) => [v.column, v.value.trim()]),
      )
      if (key === 'payments') row.href = r.values[0].hyperlink
      rows.push(row)
    }
  }
  check(rows.length === d.totalItems, 'Truncated ' + key)
  return rows
}
function bills(data) {
  const result = new Map()
  function add(href, year, number) {
    const [path, q] = href.split('?')
    check(
      path === '/Searches/Real/Account/BillDetail.aspx' && q,
      'Unexpected bill link',
    )
    const pairs = q
      .split('&')
      .map((s) =>
        s.split('=').map((x) => decodeURIComponent(x.replace(/\+/g, ' '))),
      )
    const v = Object.fromEntries(pairs)
    check(
      pairs.length === 5 &&
        Object.keys(v).sort().join() === 'a,b,n,p,y' &&
        v.p === data.search.PrimaryKey &&
        v.a === String(data.search.AlternateKey) &&
        /^\d+$/.test(v.b) &&
        /^[1-9]\d*$/.test(v.n) &&
        /^20\d\d$/.test(v.y) &&
        v.y === String(year) &&
        v.n === String(number),
      'Conflicting bill reference',
    )
    check(
      !result.has(v.y) ||
        (result.get(v.y).b === v.b && result.get(v.y).n === v.n),
      'More than one bill for tax year',
    )
    result.set(v.y, v)
  }
  for (const r of data.payments) add(r.href, r.TaxYear, r.BillNumber)
  let items = 0
  for (const section of data.balance.sections)
    for (const group of section.groups) {
      items += group.items.length
      const tile = group.tile,
        field = (k) =>
          tile.fields.find((c) => clean(c.displayText) === k)?.value
      const links = tile.links.filter(
        (c) => c.displayText === 'Funds Breakdown',
      )
      check(links.length === 1, 'Missing tax breakdown')
      add(links[0].url, field('Tax Year'), field('Bill Number'))
    }
  check(items === data.balance.itemsCount, 'Incomplete bill list')
  return [...result.values()].sort((a, b) => b.y - a.y)
}
async function acquireParcel({ input, params, tools, ...other }) {
  const pin = input?.parcel_id
  check(
    typeof pin === 'string' &&
      pinPattern.test(pin) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length &&
      !Object.keys(other).length,
    'Expected only a Beaufort parcel_id string',
  )
  async function read(key, request) {
    const response = await tools.http.request(request)
    check(response.status === 200, key + ' HTTP ' + response.status)
    const d = response.json()
    await tools.capture.save(key, response)
    return d
  }
  const data = { search: one(await read('search', search(pin)), pin) }
  for (const key of Object.keys(modules)) {
    const d = await read(key, detail(key, pin, data.search.AlternateKey))
    data[key] =
      key === 'summary' ? summary(d) : key === 'balance' ? d : table(key, d)
    if (key === 'summary') address(data.search, data.summary)
  }
  for (const bill of bills(data)) {
    const d = await read(
      'bill' + bill.y,
      detail('funds', pin, data.search.AlternateKey, bill),
    )
    check(table('funds', d).length, 'Empty bill')
  }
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
