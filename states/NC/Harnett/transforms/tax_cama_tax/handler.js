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
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source.replace(/-/g, '_')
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
      !valid(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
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
  const id = caps.find((c) => c.name === 'basicsearchform')?.request?.json?.AlternateParcelIdentifier
  verify(id)
  const seen = new Set()
  const r = await gather(
    id,
    async (name, path, json) => {
      const req = caps.find((c) => c.name === name)?.request
      check(
        !seen.has(name) &&
          req?.method === 'POST' &&
          req.url === (base + path).replace(/\/$/, '') &&
          !Object.keys(req.multiValueQueryString || {}).length &&
          Object.keys(req.json || {}).length === Object.keys(json).length &&
          Object.entries(json).every(([k, v]) => req.json[k] === v),
        'Mismatched request ' + name,
      )
      seen.add(name)
      return helpers.readCapture(name)
    },
    load,
  )
  check(seen.size === caps.length, 'Unexpected captures')
  await put('property', r.property)
  await cite('property', 'property', 'basicsearchform')
  await cite('property', 'property', 'basicsearch')
  await put('normalized_address', r.addr)
  await cite('normalized_address', 'normalized_address', 'basicsearch')
  await link('property_has_address', 'property', 'normalized_address')
  await put('file', {
    name: 'Harnett property record card ' + id,
    original_url: base + 'AppraisalCard.aspx?prid=' + r.prid,
  })
  await link('property_has_file', 'property', 'file')
  await put('location', {
    lot: /^(?:L|LOT)#([A-Z0-9-]+)\b/.exec(r.property.property_legal_description_text)?.[1] || null,
    township: r.township || null,
    block: null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await cite('property', 'property', 'taxbillsearchform')
  await cite('property', 'property', 'taxbillsearch')
  async function save(data, src) {
    const key = await put('tax', data, src, 'tax_' + data.tax_year)
    await link('property_has_tax', 'property', key)
    return key
  }
  const current = await save(r.current, 'parcel')
  await cite('tax', current, 'basicsearch')
  await link('tax_has_file', current, 'file')
  let county = false
  for (const { year, fieldsBill: f, charges, levy } of r.history.slice().reverse()) {
    const amount = (k) => number(f[k])
    const cents = (x) => Math.round(number(x) * 100)
    const tax = {
      tax_year: +year,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
      property_assessed_value_amount: amount('TAXABLE VALUE'),
    }
    const market = amount('PARCEL VALUE TOTAL')
    check(
      market - amount('DEFERRED VALUE') === tax.property_assessed_value_amount,
      'Deferred value conflict ' + year,
    )
    // The bill labels the pre-exemption real estate assessment “Taxable Value”.
    // The net basis can include personal property, so verify the split first.
    if (amount('PERSONAL VALUE') === 0) {
      tax.property_exemption_amount = amount('EXEMPTION')
      tax.property_taxable_value_amount = amount('NET TAXABLE VALUATION')
      check(
        tax.property_assessed_value_amount - tax.property_exemption_amount ===
          tax.property_taxable_value_amount,
        'Taxable basis conflict ' + year,
      )
    }
    if (market > 0) tax.property_market_value_amount = market
    // Migrated bills may publish a parcel total with all component fields zero.
    const sum = amount('BUILDING VALUE') + amount('OUTBUILDING VALUE') + amount('LAND VALUE')
    if (sum > 0) {
      check(sum === market, 'Bill market imbalance ' + year)
      tax.property_building_amount = amount('BUILDING VALUE')
      tax.property_land_amount = amount('LAND VALUE')
    }
    const total = charges.reduce((n, x) => n + cents(x.cell[1]), 0)
    check(total === cents(levy) && total === cents(f['ORIGINAL LEVY']), 'Levy mismatch ' + year)
    const taxes = charges.filter((x) => /\bTAX$/.test(clean(x.cell[0])))
    if (
      !amount('PERSONAL VALUE') &&
      taxes.length &&
      charges.every((x) => /\b(TAX|FEE|INTEREST)$/.test(clean(x.cell[0])))
    )
      tax.yearly_tax_amount = taxes.reduce((n, x) => n + cents(x.cell[1]), 0) / 100
    const key = await save(tax, 'bill' + year)
    await cite('tax', key, 'taxbillsearch')
    await cite('tax', key, 'charges' + year)
    if (taxes.some((x) => clean(x.cell[0]) === 'HARNETT COUNTY TAX')) {
      if (!county) {
        await put(
          'tax_authority',
          {
            authority_name: 'Harnett County',
            authority_category: 'County',
            authority_account_identifier: null,
          },
          'charges' + year,
        )
        await link('property_has_tax_authority', 'property', 'tax_authority')
        county = true
        await link('tax_has_authority', key, 'tax_authority')
      }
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
