const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  cityZip = cityZip.replace(/\./g, '')
  const place = /^([A-Z][A-Z '-]*) IN (46[34]\d{2})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw invalidSourceRecord;
  if (unit.includes(' ') && !/^(?:APT|STE|UNIT|SUITE|#) [A-Z0-9-]+$/.test(unit)) throw invalidSourceRecord;
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|WITHHELD|TEMPORARY|VARIOUS|MULTIPLE|TEST|PLACEHOLDER|INVALID|PENDING|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Lake',
    country_code: 'US',
    route_number: null,
  }
}
// Lake County Treasurer, public account page. Both query keys are representations of the same state PIN.
const origin = 'https://in-lake.publicaccessnow.com'
const modules = {
  parcel: '465',
  current: '462',
  caps: '621',
  levies: '622',
  details: '623',
  due: '660',
  bill: '636',
  prior: '624',
  installments: '629',
}
function request(k, id) {
  if (typeof id !== 'string' || !/^45-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id))
    throw invalidSourceRecord;
  return {
    url:
      origin + '/API/' + (k === 'bill' ? 'PaymentBill/Bill' : 'AccountSummary/AccountSummary') + '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[k], TabId: '49' },
    multiValueQueryString: { p: [id.replace(/[.-]/g, '')], a: [id], moduleId: [modules[k]] },
  }
}
function cells(r) {
  if (!Array.isArray(r.summaryData) || !r.summaryData.length) throw Error('No public summary data')
  return r.summaryData.flatMap((g) =>
    g.columnData.map((c) => {
      if (c.isRedactedField || c.value.isRedactedField) throw Error('Redacted account')
      return [clean(c.name.text), clean(c.value.text)]
    }),
  )
}
function field(rows, name) {
  const matches = rows.filter(([k]) => k === name)
  if (matches.length !== 1 || !matches[0][1]) throw Error('Missing or ambiguous ' + name)
  return matches[0][1]
}
function parcel(data, id) {
  const fields = cells(data)
  if (field(fields, 'Parcel Number') !== id || field(fields, 'Property Type') !== 'Real Property')
    throw invalidSourceRecord;
  // This module prints the street direction before the house number.
  const m =
    /^(?:(N|S|W|E|NW|NE|SW|SE) )?(\d+[A-Z]?) (.+?), ([A-Z][A-Z. '-]*) IN\. (46[34]\d{2}(?:-\d{4})?)$/.exec(
      field(fields, 'Location').toUpperCase(),
    )
  if (!m) throw Error('Missing complete Lake property location')
  const site = address([m[2], m[1], m[3]].filter(Boolean).join(' '), '', m[4] + ' IN ' + m[5])
  const year = field(fields, 'Tax Year')
  const y = /^(20\d{2}) Pay (20\d{2})$/.exec(year)
  if (!y || +y[2] !== +y[1] + 1) throw Error('Invalid tax year')
  const legal = field(fields, 'Legal Description')
  const unit = /\b(?:APT|APARTMENT)[. ]+([A-Z0-9-]+)/i.exec(legal)
  if (
    (unit && unit[1].toUpperCase() !== site.unit_identifier) ||
    (/\bCONDOMINI/i.test(legal) && !site.unit_identifier)
  )
    throw invalidSourceRecord;
  return { site, legal, year, y: +y[1], district: field(fields, 'Taxing Unit') }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const get = (k) => JSON.parse(readCaptureBytes(k).toString())
  const id = field(cells(get('parcel')), 'Parcel Number')
  const { site, legal, year, y, district } = parcel(get('parcel'), id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  if (caps.length !== Object.keys(modules).length) throw Error('Unexpected account captures')
  for (const key of Object.keys(modules)) {
    const req = caps.find((c) => c.name === key)?.request
    const expected = request(key, id)
    const q = req?.multiValueQueryString
    const headers = Object.fromEntries(
      Object.entries(req?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    )
    if (
      req?.url !== expected.url ||
      req.method !== 'GET' ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== 3 ||
      Object.keys(expected.multiValueQueryString).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(expected.multiValueQueryString[k]),
      ) ||
      (req.headers && (headers.moduleid !== modules[key] || headers.tabid !== '49'))
    )
      throw Error('Unexpected tax request ' + key)
    const name = 'source_http_request_' + key
    await writeJson(name, req)
    await link('source_http_request_has_source_document', name, input.capture_documents[key])
  }
  const emit = async (name, type, obj, keys) => {
    await writeJson(name, obj)
    for (const key of keys) await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  const record = async (type, obj, edge = type) => {
    await emit(type, type, obj, ['parcel'])
    if (type !== 'property') await link('property_has_' + edge, 'property', type)
  }
  await record('property', {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: 'LandParcel',
  })
  await record('normalized_address', site, 'address')
  await record('location', { township: null, range: null, section: null, block: null })
  await record('file', {
    name: 'Lake County Treasurer account ' + id,
    original_url: origin + '/PropertyTax/TaxSearch/Account.aspx?p=' + id.replace(/[.-]/g, '') + '&a=' + id,
  })
  await record('tax_authority', {
    authority_name: district,
    authority_category: null,
    authority_account_identifier: null,
  })
  const num = (x) => {
    if (!/^-?\d+(?:\.\d+)?$/.test(String(x)) || !Number.isFinite(+x)) throw Error('Invalid tax number')
    return +x
  }
  const eq = (a, b, name, tolerance = 0.001) => {
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > tolerance)
      throw Error('Conflicting ' + name + ' ' + a + ' vs ' + b)
  }
  const current = cells(get('current')),
    prior = cells(get('prior')),
    details = get('details').summaryData
  if (
    field(current, 'Assessed Value And Tax Summary') !== year ||
    !field(prior, 'Field name').startsWith('PREVIOUS YEAR TAX INFORMATION FOR ' + (y - 1) + ' PAY ' + y + ' ')
  )
    throw invalidSourceRecord;
  const currentValue = (prefix) => {
    const rows = current.filter(([k]) => k.startsWith(prefix + '. '))
    if (rows.length !== 1) throw invalidSourceRecord;
    return num(rows[0][1])
  }
  const gross = currentValue('2'),
    ded = -currentValue('2a'),
    net = currentValue('3'),
    rate = currentValue('3a'),
    liability = currentValue('4'),
    tax = currentValue('5')
  eq(currentValue('1a') + currentValue('1b') + currentValue('1c'), gross, 'assessed value')
  eq(gross - ded, net, 'net assessment')
  eq((net * rate) / 100, liability, 'rate', 0.025)
  eq(
    current.filter(([k]) => /^4[a-z]?\./.test(k)).reduce((n, [, v]) => n + num(v), 0),
    tax,
    'credits',
    0.02,
  )
  const rows = (k) => cells(get(k))
  const levies = rows('levies')
  if (field(levies, 'Taxing Authority') !== year) throw invalidSourceRecord;
  eq(num(field(levies, 'Total')), liability, 'levies')
  const group = (label) => {
    const groups = details.filter((g) => g.label === label)
    if (groups.length !== 1) throw Error('Missing ' + label)
    return cells({ summaryData: groups })
  }
  const deductions = group('Type of Deductions'),
    values = group('Type of Deductions Values')
  const charges = group('Levying Authority Values')
  if (values[0][1] !== year || charges[0][1] !== year || deductions.length !== values.length)
    throw invalidSourceRecord;
  const extra = num(charges.at(-1)[1])
  eq(
    charges.slice(1, -1).reduce((n, [, v]) => n + num(v), 0),
    extra,
    'special charges',
  )
  const billed = num(field(rows('due'), 'Total Due for ' + year.replace('Pay', 'pay')))
  eq(num(field(deductions, 'TOTAL DEDUCTIONS')), ded, 'deductions')
  eq(
    deductions.slice(1, -1).reduce((n, [, v]) => n + num(v), 0),
    ded,
    'deduction items',
  )
  for (let i = 1; i < values.length; i++) eq(num(deductions[i][1]), num(values[i][1]), 'deduction column')
  const capsData = rows('caps')
  eq(num(capsData[0][1]) + num(capsData[1][1]), num(capsData[2][1]), 'tax cap', 0.02)
  const bill = get('bill'),
    groups = bill.sections.flatMap((s) => s.groups)
  if (
    groups.length !== 1 ||
    bill.itemsCount !== 2 ||
    groups[0].items.length !== 2 ||
    String(groups[0].tile.fields[0].value) !== String(y + 1) ||
    groups[0].tile.fields[1].value !== id
  )
    throw invalidSourceRecord;
  const find = (cols, k) => {
    const found = cols.filter((c) => c.displayText === k)
    if (found.length !== 1 || found[0].isRedactedField) throw Error('Missing ' + k)
    return found[0]
  }
  let total = 0,
    other = 0,
    past = 0
  for (const [i, row] of groups[0].items.entries()) {
    if (find(row.columns, 'Installment').value !== ['Spring', 'Fall'][i])
      throw invalidSourceRecord;
    const line = find(row.columns, 'Taxes and Charges')
    const part = (k) => num(find(line.valueDetails, k).value)
    const currentTax = part('Current Property Tax'),
      charge = part('Other Charges'),
      arrears = part('Delinquent Tax') + part('Delinquent Penalty')
    eq(num(line.value), currentTax + charge + arrears, 'installment detail')
    total += currentTax
    other += charge
    past += arrears
  }
  eq(total, tax, 'installment totals')
  eq(other, extra, 'other charges')
  eq(billed, total + other + past, 'bill including delinquency')
  const prev = (k) => num(field(prior, k))
  const land = prev('Gross Assessed Value of Land'),
    improvements = prev('Gross Assessed Value of Improvements'),
    discount = prev('Total Deduction Amount'),
    oldRate = prev('Tax Rate'),
    oldTax = prev('Net Tax'),
    oldGross = prev('Gross Tax Liability')
  eq(((land + improvements - discount) * oldRate) / 100, oldGross, 'prior rate', 0.025)
  eq(
    oldGross - prev('Minus Total Credit Amount (State, Local and Circuit Breaker)'),
    oldTax,
    'prior credits',
    0.02,
  )
  const old = get('installments').summaryData
  if (old.length !== 2) throw Error('Missing prior installments')
  eq(
    old.reduce((n, g) => n + num(field(cells({ summaryData: [g] }), 'Property Tax Amount')), 0),
    oldTax,
    'prior installments',
  )
  async function annual(yr, av, exempt, mills, amount, keys, building = null, land = null) {
    if (Math.min(av, exempt, av - exempt, mills, amount, building ?? 0, land ?? 0) < 0)
      throw invalidSourceRecord;
    const name = 'tax_' + yr
    await emit(
      name,
      'tax',
      {
        tax_year: yr,
        property_building_amount: building,
        property_land_amount: land,
        property_assessed_value_amount: av,
        property_taxable_value_amount: av - exempt,
        property_exemption_amount: exempt,
        yearly_tax_amount: amount,
        millage_rate: Number((mills * 10).toFixed(6)),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      ['parcel', ...keys],
    )
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
  }
  await annual(y, gross, ded, rate, tax, ['current', 'details', 'levies', 'bill', 'due', 'caps'])
  await link('tax_has_authority', 'tax_' + y, 'tax_authority')
  await annual(
    y - 1,
    land + improvements,
    discount,
    oldRate,
    oldTax,
    ['prior', 'installments'],
    improvements,
    land,
  )
  let linked = false
  for (const [i, [label, v]] of deductions.slice(1, -1).entries()) {
    if (!num(v)) continue
    const name = 'tax_exemption_' + i
    await emit(
      name,
      'tax_exemption',
      {
        tax_year: y,
        exemption_type:
          label === 'Homestead/Standard'
            ? 'Homestead'
            : label === 'Supplemental Standard'
              ? 'Add. Homestead'
              : null,
        exemption_value: num(v),
      },
      ['details'],
    )
    // One direct exemption link is available. Every item retains its year and source.
    if (!linked) await link('tax_has_exemptions', 'tax_' + y, name)
    linked = true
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
