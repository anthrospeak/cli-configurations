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
  /\b(?:NONE|UNASSIGNED|TBD|TBA|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNKNOWN|MISSING|UNAVAILABLE|UNNAMED|UNDEFINED|REDACTED|INVALID|NULL|VACANT|UNINCORPORATED|VARIOUS|MULTIPLE|P O BOX|PO BOX|BOX|TEST|UNK|NA|DUMMY|PENDING|TEMP|NOT PROVIDED|NO LOCATION|NOT AVAILABLE|NO NAME|UNDETERMINED|TBC|X{2,})\b/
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
    'St Ave Ct Dr Rd Ln Way Trl Pkwy Nck Bnd Path Pl Blvd Sq Ter Cir Pt Hwy Aly Run Loop Walk Cv Trce Hbr Xing Ext Rdg Lndg Grv'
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
  for (const value of [unit, m[3]])
    if (value != null)
      check(
        /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) &&
          !placeholder.test(value) &&
          !/^0+$/.test(value),
        'Invalid unit',
      )
  check(!/^UNITS? \S+ (?:AND|&|THRU|TO) /.test(legal), 'Multiple units')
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
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const manifest = input.captures,
    caps = manifest.captures
  const pin = caps.find((c) => c.name === 'search')?.request.json?.keywords
  check(
    typeof pin === 'string' &&
      pinPattern.test(pin) &&
      manifest.sourceUrl === search(pin).url &&
      [manifest.request_identifier, input.parcel?.parcel_identifier].every(
        (x) => x == null || x === pin,
      ),
    'Unexpected parcel selector',
  )
  let sequence = 0
  const links = []
  const link = (type, from, to) =>
    links.push({ type, from, to, name: 'rel_' + ++sequence })
  const req = (k) => 'source_http_request_' + k
  async function emit(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, req(source))
  }
  const same = (a, b) =>
    Object.keys(a || {}).length === Object.keys(b || {}).length &&
    Object.entries(b || {}).every(
      ([k, v]) => JSON.stringify(a[k]) === JSON.stringify(v),
    )
  let used = 0
  async function read(key, expected) {
    const matches = caps.filter((c) => c.name === key),
      r = matches[0]?.request,
      doc = input.capture_documents?.[key]
    check(
      matches.length === 1 &&
        doc &&
        r.url === expected.url &&
        r.method === expected.method &&
        same(r.multiValueQueryString, expected.multiValueQueryString) &&
        same(r.json, expected.json) &&
        Object.entries(r.headers || {}).every(
          ([k, v]) => expected.headers[k] === v,
        ),
      'Missing or conflicting request ' + key,
    )
    // Elephant drops DNN routing headers. Use the table selectors in detail() and search() for replay.
    await writeJson(req(key), r)
    await link('source_http_request_has_source_document', req(key), doc)
    used++
    return JSON.parse(await readCapture(key))
  }
  const data = { search: one(await read('search', search(pin)), pin) }
  const f = data.search
  for (const key of Object.keys(modules)) {
    const d = await read(key, detail(key, pin, f.AlternateKey))
    data[key] =
      key === 'summary' ? summary(d) : key === 'balance' ? d : table(key, d)
  }
  const s = data.summary,
    site = address(f, s)
  const history = []
  for (const ref of bills(data)) {
    const key = 'bill' + ref.y
    const rows = table(
      'funds',
      await read(key, detail('funds', pin, f.AlternateKey, ref)),
    )
    check(rows.length, 'Empty funds table')
    history.push({ ref, key, rows })
  }

  check(used === caps.length, 'Unexpected extra capture')
  const legal = clean(f.LegalDescription),
    cls = upper(s['Property Class'])
  const prop = {
    property_type: /\bSINGLEFAMILY\b/.test(cls)
      ? 'SingleFamily'
      : /^(RES|COM)VAC\b/.test(cls)
        ? 'VacantLand'
        : 'LandParcel',
    parcel_identifier: f.PrimaryKey,
    property_legal_description_text: legal || null,
  }
  if (/^RES(IMP|VAC)\b/.test(cls)) prop.property_usage_type = 'Residential'
  if (/^COM(IMP|VAC)\b/.test(cls)) prop.property_usage_type = 'Commercial'
  if (/\bCONDOMINIUM(LAND)?\b/.test(cls))
    prop.ownership_estate_type = 'Condominium'
  if (/^(RES|COM)VAC\b/.test(cls)) prop.build_status = 'VacantLand'
  if (/^(RES|COM)IMP\b/.test(cls)) prop.build_status = 'Improved'
  const sub = /^LOT [A-Z0-9-]+ (.+?) S\/D\b/.exec(legal)
  if (sub) prop.subdivision = sub[1]
  const original_url =
    origin +
    '/Searches/Real/Detail.aspx?p=' +
    encodeURIComponent(pin) +
    '&a=' +
    f.AlternateKey
  const sources = ['search', 'summary']
  await emit('normalized_address', 'site', site, ...sources)
  await emit(
    'file',
    'file',
    { name: 'Beaufort County real property ' + pin, original_url },
    'search',
  )
  await link('property_has_file', 'property', 'file')
  const location = {
    lot: /^LOT ([A-Z0-9-]+) (?!AND |& |TO |THRU )/.exec(legal)?.[1] ?? null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
    latitude: null,
    longitude: null,
  }
  await emit('location', 'location', location, 'search')
  await link('property_has_location', 'property', 'location')

  await emit('property', 'property', prop, ...sources)
  await link('property_has_address', 'property', 'site')

  // Assessment comparison, effective-year changes and annual bills have distinct semantics.
  const year = (x) => {
    check(/^(19|20)\d\d$/.test(x), 'Invalid year')
    return +x
  }
  const money = (x) => {
    check(
      /^\$?-?(?:\d+|\d{1,3}(?:,\d{3})+)(\.\d{1,2})?$/.test(x),
      'Invalid amount ' + x,
    )
    return Number(x.replace(/[$,]/g, ''))
  }
  const base = (y) => ({
    tax_year: year(y),
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  })
  const events = []
  for (const [i, r] of data.values.entries()) {
    const tax = base(r.EffectiveYear)
    tax.property_land_amount = money(r.land_assess)
    tax.property_building_amount = money(r.imp_assess)
    tax.property_market_value_amount = money(r.TotalAssessedValue)
    check(
      tax.property_land_amount + tax.property_building_amount ===
        tax.property_market_value_amount,
      'Conflicting value history',
    )
    events.push({
      tax,
      keys: ['values'],
      label: 'Value history ' + (i + 1) + ' ' + r.ChangeReasonDesc,
    })
  }
  const annual = new Map()
  for (const prefix of ['p', 'c']) {
    const fields = {}
    for (const r of data.assessment) {
      const k = r[prefix + 'ValueDescr']
      check(k && !Object.hasOwn(fields, k), 'Duplicate annual field')
      fields[k] = r[prefix + 'DisplayValue']
    }
    const y = fields[prefix === 'p' ? 'Prior Year' : 'Current Year'],
      tax = base(y)
    check(!annual.has(y), 'Duplicate annual assessment')
    for (const [label, key] of Object.entries({
      'Appraised Value Land': 'property_land_amount',
      'Appraised Value Improvements': 'property_building_amount',
      'Total Appraised Value': 'property_market_value_amount',
      'Exemption Amount': 'property_exemption_amount',
      'Taxable Value': 'property_taxable_value_amount',
      'Assessed Value': 'property_assessed_value_amount',
    })) {
      check(Object.hasOwn(fields, label), 'Missing ' + label)
      if (fields[label]) tax[key] = money(fields[label])
    }
    check(
      tax.property_market_value_amount != null &&
        (tax.property_land_amount ?? 0) +
          (tax.property_building_amount ?? 0) ===
          tax.property_market_value_amount,
      'Conflicting appraisal',
    )
    annual.set(y, { tax, keys: ['assessment'], label: 'Assessment ' + y })
  }
  for (const { ref, key, rows } of history) {
    const event = annual.get(ref.y) || { tax: base(ref.y), keys: [] }
    const tax = event.tax
    let mills = 0,
      cents = 0
    const bases = new Set()
    for (const r of rows) {
      const rate = r.NetRate === '' ? 0 : Number(r.NetRate)
      const net = money(r.NetTaxAmount),
        gross = money(r.GrossTaxAmount),
        credit = money(r.CreditAmount)
      check(
        Number.isFinite(rate) &&
          rate >= 0 &&
          Math.abs(gross + credit - net) < 0.011,
        'Fund tax conflict',
      )
      if (!rate) {
        check(
          !net || /FEE|PENALTY|SURCHARGE|INTEREST/i.test(r.TAFDescr),
          'Unclassified flat charge',
        )
        continue
      }
      const assessed = money(r.AssessedValue),
        exemption = money(r.ExemptionValue),
        taxable = money(r.TaxableValue)
      check(
        Math.abs(assessed - exemption - taxable) < 0.011,
        'Conflicting fund base',
      )
      bases.add([assessed, exemption, taxable].join())
      mills += rate * 1000
      cents += Math.round(net * 100)
    }
    check(bases.size && cents >= 0, 'No annual ad valorem tax')
    tax.yearly_tax_amount = cents / 100
    tax.millage_rate = Number(mills.toFixed(7))
    if (bases.size === 1) {
      // The fund base is already net of account exemptions. Compare only
      // TaxableValue, never replace the gross assessment or account exemption.
      const taxable = Number([...bases][0].split(',')[2])
      check(
        tax.property_taxable_value_amount == null ||
          tax.property_taxable_value_amount === taxable,
        'Account and bill disagree on taxable value',
      )
      tax.property_taxable_value_amount = taxable
    }
    event.keys.push(key)
    if (data.payments.some((r) => r.TaxYear === ref.y))
      event.keys.push('payments')
    if (
      data.balance.sections.some((s) =>
        s.groups.some((g) =>
          g.tile.links.some((l) => l.url?.includes('b=' + ref.b)),
        ),
      )
    )
      event.keys.push('balance')
    event.label = 'Tax bill ' + ref.n
    event.url =
      origin +
      '/Searches/Real/Account/BillDetail.aspx?p=' +
      encodeURIComponent(pin) +
      '&a=' +
      ref.a +
      '&y=' +
      ref.y +
      '&n=' +
      ref.n +
      '&b=' +
      ref.b
    annual.set(ref.y, event)
  }

  events.push(
    ...[...annual.values()].sort((a, b) => b.tax.tax_year - a.tax.tax_year),
  )
  let linkedExemption = false
  const processed = new Map()
  for (const [i, { tax, keys, label, url }] of events.entries()) {
    const key = JSON.stringify(tax),
      id = processed.get(key) || 'tax_' + i
    if (!processed.has(key)) {
      await emit('tax', id, tax, ...keys)
      await link('property_has_tax', 'property', id)
      processed.set(key, id)
      if (tax.property_exemption_amount > 0) {
        const ex = 'exemption_' + i
        await emit(
          'tax_exemption',
          ex,
          {
            tax_year: tax.tax_year,
            exemption_type: null,
            exemption_value: tax.property_exemption_amount,
            taxable_value_amount: tax.property_taxable_value_amount,
          },
          'assessment',
        )
        // Only one tax_has_exemptions edge is permitted by the Tax group.
        if (!linkedExemption) {
          await link('tax_has_exemptions', id, ex)
          linkedExemption = true
        }
      }
    }
    const file = 'event_' + i
    await emit(
      'file',
      file,
      {
        name: 'Beaufort ' + pin + ' ' + tax.tax_year + ' ' + label,
        original_url: url || original_url,
      },
      ...keys,
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', id, file)
  }

  for (const relation of links) await writeRelationship(relation)
}




async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
