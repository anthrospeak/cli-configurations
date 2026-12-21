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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

import { load } from 'cheerio'
async function mapPreparedRecord(helpers) {
  const { caps, link, put, cite, verify, finish } = context(helpers)
  const id = caps.find((c) => c.name === 'realestatesearchform')?.request?.json?.ParcelNumber
  check(typeof id === 'string', 'Invalid selector type')
  verify(id)
  const read = new Set()
  const r = await gather(
    id,
    async (name, path, json) => {
      const req = caps.find((c) => c.name === name)?.request
      check(
        !read.has(name) &&
          req?.method === 'POST' &&
          req.url === (base + path).replace(/\/$/, '') &&
          Object.keys(req.multiValueQueryString || {}).length === 0 &&
          Object.keys(req.json || {}).length === Object.keys(json).length &&
          Object.entries(json).every(([k, v]) => req.json[k] === v),
        'Mismatched source ' + name,
      )
      read.add(name)
      return helpers.readCapture(name)
    },
    load,
  )
  check(read.size === caps.length, 'Unexpected evidence')
  const { prop, address, info, year } = r
  const page = await helpers.readCapture('parcel')
  check(
    page.includes(base + 'AppraisalCard.aspx?prid=' + r.prid + "'") &&
      page.includes(base + 'TaxBillSearch/Parcel?id=' + id + "'"),
    'Conflicting source links',
  )
  async function property() {
    await put('property', prop)
    await cite('property', 'property', 'realestatesearchform')
    await cite('property', 'property', 'realestatesearch')
    await put('normalized_address', address)
    await cite('normalized_address', 'normalized_address', 'realestatesearch')
    await link('property_has_address', 'property', 'normalized_address')
  }

  await property()
  await put('location', {
    lot: /^LOT ([A-Z0-9-]+)\b/.exec(info['LEGAL DESCRIPTION'])?.[1] || null,
    block: null,
    range: null,
    township: null,
    section: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Granville County parcel tax records ' + id,
    original_url: base + 'TaxBillSearch/Parcel?id=' + id,
  })
  await link('property_has_file', 'property', 'file')
  await cite('property', 'property', 'taxbillsearchform')
  await cite('property', 'property', 'taxbillsearch')
  async function tax(data, source) {
    const key = await put('tax', data, source, 'tax_' + data.tax_year)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
    return key
  }
  const current = await tax(r.value, 'parcel')
  await cite('tax', current, 'realestatesearch')
  let county = false
  for (const { y, f, charges, levy } of r.annual) {
    const cents = (v) => Math.round(num(v) * 100)
    check(+y < +year, 'Conflicting roll')
    const data = {
      tax_year: +y,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_exemption_amount: num(f.EXEMPTION),
      property_taxable_value_amount: num(f['TAXABLE VALUE']),
    }
    const personal = num(f['PERSONAL VALUE'])
    check(
      data.property_taxable_value_amount + personal === num(f['TOTAL VALUATION']) &&
        num(f['TOTAL VALUATION']) - num(f.EXEMPTION) === num(f['NET TAXABLE VALUATION']),
      'Conflicting property/personal breakdown ' + y,
    )
    const market = num(f['PARCEL VALUE TOTAL'])
    // Historical migrated bills can show all-zero market components alongside a positive taxable value.
    if (market > 0) {
      check(
        num(f['LAND VALUE']) + num(f['BUILDING VALUE']) + num(f['OUTBUILDING VALUE']) === market,
        'Inconsistent bill values ' + y,
      )
      data.property_land_amount = num(f['LAND VALUE'])
      data.property_building_amount = num(f['BUILDING VALUE'])
      data.property_market_value_amount = market
    }
    const total = charges.reduce((sum, row) => sum + cents(row.cell[1]), 0)
    check(total === cents(f['ORIGINAL LEVY']) && total === cents(levy), 'Inconsistent levy ' + y)
    const adValorem = charges.filter(
      (row) => num(row.cell[1]) > 0 && !/\b(?:FEE|INTEREST|LATE LIST)\b/i.test(row.cell[0]),
    )
    if (
      personal === 0 &&
      adValorem.length &&
      adValorem.every((row) => /^(?:1 Granville County Tax|Fire Rescue)$/i.test(row.cell[0]))
    ) {
      data.yearly_tax_amount = adValorem.reduce((sum, row) => sum + cents(row.cell[1]), 0) / 100
    }
    const key = await tax(data, 'bill' + y)
    await cite('tax', key, 'charges' + y)
    await cite('tax', key, 'taxbillsearch')
    if (!county && adValorem.some((row) => row.cell[0] === '1 Granville County Tax')) {
      await put(
        'tax_authority',
        {
          authority_name: 'Granville County',
          authority_category: 'County',
          authority_account_identifier: null,
        },
        'charges' + y,
      )
      await link('property_has_tax_authority', 'property', 'tax_authority')
      await link('tax_has_authority', key, 'tax_authority')
      county = true
    }
  }

  finish()
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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
