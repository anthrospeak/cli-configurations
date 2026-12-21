const base = 'https://taxsearch.co.davidson.nc.us/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{5}[A-Z0-9]{8,11}$/.test(id)
function amount(value) {
  if (!/^(?:[0-9]+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(value)) throw Error('Missing or invalid amount')
  return Number(String(value).replace(/,/g, ''))
}
function fields(html, load) {
  const $ = load(html)
  const result = {}
  $('.info-row-label').each((_, el) => {
    const key = clean($(el).text()).replace(/ *:$/, '')
    if (Object.hasOwn(result, key)) throw Error('Duplicate field ' + key)
    result[key] = clean($(el).next('.info-row-text').text())
  })
  return result
}
function table(data) {
  if (
    !Array.isArray(data.rows) ||
    data.rows.length !== data.numRecords ||
    data.total > 1 ||
    data.rows.some((r) => !Array.isArray(r.cell))
  )
    throw invalidSourceRecord;
  return data.rows
}
const invalid =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|TBA|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|UNAVAILABLE|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX|PENDING|TEST)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(
    ' ',
  )
function address(raw) {
  const line = clean(raw)
  const [, street, zip, plus] = /^(.+?)(?: (\d{5})(?:-(\d{4}))?)?$/.exec(line) || []
  const unit = /^(.+?) (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/.exec(street)
  const parts = (unit?.[1] || street || '').split(' ')
  const number = parts.shift()
  const dir = /^(N|S|E|W|NE|SE|NW|SW)$/
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const end = parts.pop()
  const suffix = suffixes.find((s) => s.toUpperCase() === end)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:STE|APT|UNIT|SUITE|LOT|BLDG)\b/.test(name) ||
    invalid.test(line) ||
    /^(?:0+|-+)$/.test(unit?.[2] || '') ||
    (zip && !/^2[78]\d{3}$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[2] || null,
    route_number: null,
    city_name: null,
    county_name: 'Davidson',
    state_code: 'NC',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function checkStreet(raw, site) {
  if (!clean(raw)) return
  // Before construction, older records may show only the same unnumbered street.
  if (
    !site.unit_identifier &&
    clean(raw) ===
      [
        site.street_pre_directional_text,
        site.street_name,
        site.street_suffix_type.toUpperCase(),
        site.street_post_directional_text,
      ]
        .filter(Boolean)
        .join(' ')
  )
    return
  const other = address(raw)
  for (const k in other) {
    if ((k === 'postal_code' || k === 'plus_four_postal_code') && !other[k]) continue
    if (site[k] !== other[k]) throw invalidSourceRecord;
  }
}
async function collect(id, read, load) {
  const form = await read('search', 'TaxBillSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'true',
    UnpaidBillsOnly: false,
  })
  if (!form.includes('PopulateTable("PayTaxBills"') && !form.includes('PopulateTable("TaxBillSearch"'))
    throw Error('Missing tax bill grid')
  const bills = []
  let site, pin, legal
  const seen = new Set()
  let total
  for (let page = 1; page <= 10; page++) {
    const data = JSON.parse(
      await read('index' + page, 'TaxBillSearch/GetSearchTableData', {
        Page: page,
        NumRows: 100,
        Table: 'TaxBillSearch',
      }),
    )
    total ??= data.numRecords
    if (
      !Number.isInteger(total) ||
      total !== data.numRecords ||
      !total ||
      total > 1000 ||
      data.total !== Math.ceil(total / 100) ||
      data.rows?.length !== Math.min(100, total - 100 * (page - 1))
    )
      throw invalidSourceRecord;
    for (const { id: key, cell: c } of data.rows) {
      if (c.length !== 9 || seen.has(key) || key !== c[0] + '/' + c[1] || !/^\d{4}\/\d+$/.test(key))
        throw Error('Invalid bill row')
      seen.add(key)
      const [parcel, ref] = String(c[7]).split(/<br\s*\/>/i)
      if (parcel !== id) continue // The public search also lists parcels sharing this prefix.
      if (ref && ((pin && ref !== pin) || !/^\d{4}-\d\d-\d\d-\d{4}[A-Z]?$/.test(ref)))
        throw invalidSourceRecord;
      if (ref) pin = ref
      if (!site) site = address(c[8])
      // Some legacy bills have only an unnumbered state route in lieu of a situs.
      // Retain those bills by exact parcel, without treating the route as an address.
      else if (ref || site.unit_identifier || !/^SR \d+(?: OFF)?$/.test(clean(c[8])))
        checkStreet(c[8], site)
      bills.push({ c, index: 'index' + page })
    }
    if (page === data.total) break
  }
  if (!site || seen.size !== total) throw invalidSourceRecord;
  for (const b of bills) {
    const { c } = b
    const [taxYear, billNumber] = c
    b.name = 'bill' + taxYear + 'x' + billNumber
    const html = await read(b.name, 'TaxBillSearch/ViewTaxBill', { taxYear, billNumber })
    const f = fields(html, load)
    if (
      f['PARCEL ID'] !== id ||
      f['YEAR-BILL NUMBER'] !== taxYear + '-' + billNumber ||
      f['PIN#'] !== (c[7].split(/<br\s*\/>/i)[1] || '') ||
      f['ACCOUNT NUMBER'] !== c[2] ||
      amount(f['ORIGINAL LEVY']) !== amount(c[4])
    )
      throw invalidSourceRecord;
    legal ??= f['LEGAL DESCRIPTION']
    const personal = amount(f['PERSONAL VALUE'])
    b.tax = {
      tax_year: Number(taxYear),
      property_building_amount: amount(f['BUILDING VALUE']),
      property_land_amount: amount(f['LAND VALUE']),
      property_assessed_value_amount: amount(f['PARCEL VALUE TOTAL']),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (!personal) {
      b.tax.property_taxable_value_amount = amount(f['NET TAXABLE VALUATION'])
      b.tax.property_exemption_amount = amount(f.EXEMPTION)
      b.tax.yearly_tax_amount = amount(f['ORIGINAL LEVY'])
    }
    b.link = html.includes('CurrentStatement.aspx?bn=' + billNumber + '&amp;ty=' + taxYear)
  }
  return {
    bills,
    site,
    property: {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: legal || null,
    },
  }
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const query = caps.find((c) => c.name === 'search')?.request.json
  const id = query?.ParcelNumber || query?.parcelNumber
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const canonical = (obj) =>
    JSON.stringify(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)))
  const src = (name) => 'source_http_request_' + name
  async function read(name, path, json) {
    const req = caps.find((c) => c.name === name)?.request
    if (
      !req ||
      used.has(name) ||
      req.url !== base + path.replace(/[/]$/, '') ||
      req.method !== (json ? 'POST' : 'GET') ||
      canonical(req.json) !== canonical(json) ||
      Object.keys(req.multiValueQueryString || {}).length
    )
      throw Error('Unexpected request ' + name)
    used.add(name)

    return readCapture(name)
  }
  const result = await collect(id, read, load)
  if (used.size !== caps.length) throw Error('Unverified captures')
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const written = new Set()
  async function cite(type, name, source) {
    if (!written.has(source)) {
      await writeJson(src(source), caps.find((c) => c.name === source).request)
      written.add(source)
    }
    await link(type + '_has_source_http_request', name, src(source))
  }
  async function put(type, data, source, name = type) {
    await writeJson(name, data)
    await cite(type, name, source)
    return name
  }
  async function locate(legal, source, township = null) {
    await put(
      'location',
      {
        township,
        range: null,
        block: /\bBL(?:K)?[- ]([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
        section: /\bS(?:EC)?[- ]([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
        lot: /\b(?:L|LT|LOT)[- ]?(\d+[A-Z]?)\b/.exec(legal)?.[1] || null,
      },
      source,
    )
    await link('property_has_location', 'property', 'location')
  }
  const { bills, site, property } = result
  await put('property', property, bills[0].name)
  await put('normalized_address', site, bills[0].index)
  await link('property_has_address', 'property', 'normalized_address')
  await locate(property.property_legal_description_text || '', bills[0].name)
  await put(
    'tax_authority',
    {
      authority_name: 'Davidson County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    bills[0].name,
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const [i, b] of bills.entries()) {
    const k = await put('tax', b.tax, b.name, 'tax_' + i)
    await cite('tax', k, b.index)
    await link('property_has_tax', 'property', k)
    if (i === 0) await link('tax_has_authority', k, 'tax_authority')
    if (b.link) {
      const file = await put(
        'file',
        {
          name: 'Davidson County tax bill ' + b.c[0] + '-' + b.c[1],
          original_url: base + '/CurrentStatement.aspx?bn=' + b.c[1] + '&ty=' + b.c[0],
        },
        b.name,
        'file_' + i,
      )
      await link('tax_has_file', k, file)
      await link('property_has_file', 'property', file)
    }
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
