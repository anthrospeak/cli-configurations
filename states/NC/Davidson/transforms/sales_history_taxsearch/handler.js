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
async function parcel(id, read, load) {
  // Use the parcel/year in the exact-match result, without assuming the calendar year.
  const form = await read('search', 'RealEstateSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'false',
    ExactMatch: true,
  })
  if (!form.includes('PopulateTable("RealEstateSearch"')) throw Error('Missing Davidson search table')
  const rows = table(
    JSON.parse(
      await read('results', 'RealEstateSearch/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table: 'RealEstateSearch',
      }),
    ),
  )
  const row = rows[0],
    c = row?.cell
  if (
    rows.length !== 1 ||
    c.length !== 10 ||
    c[0] !== id ||
    !/^20\d\d$/.test(c[1]) ||
    row.id !== id + '/' + c[1] ||
    !/^\d+$/.test(c[2])
  )
    throw invalidSourceRecord;
  const year = c[1]
  const html = await read('record', 'RealEstateSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const f = fields(html, load)
  const key = /PopulateTable\("SalesData", '\{~id~:~(\d+)~/.exec(html)?.[1]
  if (
    !key ||
    !html.includes('AppraisalCard.aspx?prid=' + key + "'") ||
    f['PARCEL ID'] !== id ||
    !/^\d{4}-\d\d-\d\d-\d{4}[A-Z]?$/.test(c[9]) ||
    f['PIN#'] !== c[9] ||
    f['ACCOUNT NUMBER'] !== c[4] ||
    !f['LEGAL DESCRIPTION'] ||
    f['LEGAL DESCRIPTION'] !== clean(c[8]) ||
    f.ADDRESS !== clean(c[3]) ||
    html.includes('Values masked')
  )
    throw invalidSourceRecord;
  const site = address(f.ADDRESS)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: f['LEGAL DESCRIPTION'],
  }
  async function detail(name, bid) {
    const args = { id: key }
    if (bid) args.bid = bid
    if (name === 'LandData') args.isfarmland = 'false'
    const body = JSON.stringify(args)
    const expected = JSON.stringify(bid ? { ...args, bid: '0' } : args).replace(/"/g, '~')
    if (!html.includes('PopulateTable("' + name + '", \'' + expected + "')"))
      throw Error('Unlinked table ' + name)
    return table(
      JSON.parse(
        await read(name.toLowerCase(), 'Base/StaticTableData/', {
          Table: name,
          Page: 1,
          NumRows: null,
          PostData: body,
        }),
      ),
    )
  }
  return { site, property, year, key, f, detail, count: Number(c[2]) }
}
function date(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing deed day')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (iso <= '1900-01-01' || iso >= '2100-01-01' || new Date(iso).toISOString().slice(0, 10) !== iso)
    throw invalidSourceRecord;
  return iso
}
async function sales(parcel, read, load) {
  const { site, property, detail } = parcel
  const id = property.parcel_identifier
  const index = await detail('SalesData')
  if (!index.length) return []
  const search = async (name, criteria, Table) => {
    const html = await read(name + 'form', 'SalesSearch/GetSearchTablePartial/', {
      PageSize: 50,
      SortBy: 'ParcelNumber-Asc',
      ExcludeMultiBuildingSales: false,
      ...criteria,
    })
    if (html === null && Table === 'SalesReport') return null
    if (!html.includes('PopulateTable("SalesSearch"')) throw Error('Missing sale search')
    const response = JSON.parse(
      await read(name, 'SalesSearch/GetSearchTableData', { Page: 1, NumRows: 100, Table }),
    )
    if (Table === 'SalesReport' && response.numRecords > response.rows?.length) return []
    return table(response)
  }
  // The sales site computes map statistics before returning rows and errors on some
  // small result sets. Request one bounded map prefix, then require a complete
  // one-to-one match of exact parcel transactions to its own SalesData table.
  const rows = await search('transactions', { MapSelection1: id.slice(0, -1) }, 'SalesSearch')
  const exact = rows.filter((r) => r.cell[0] === id)
  if (exact.length !== index.length || new Set(exact.map((r) => r.id)).size !== exact.length)
    throw invalidSourceRecord;
  const history = []
  for (const { id: sid, cell: c } of exact) {
    if (!Number.isSafeInteger(sid) || sid <= 0) throw Error('Invalid sale ID')
    const name = 'sale' + sid
    const $ = load(await read(name, 'SalesSearch/ViewParcelDetailInfo', { id: String(sid) }))
    const f = {}
    $('#parcel-main-info tr').each((_, el) => {
      const cells = $(el).children('td')
      const k = clean(cells.first().text()).replace(/:$/, '')
      if (!k || Object.hasOwn(f, k)) throw Error('Ambiguous sale field')
      f[k] = clean(cells.eq(1).text())
    })
    const day = date(f['DEED DATE'])
    const price = amount(f['SALE PRICE'])
    const book = f['DEED BOOK'],
      page = f['DEED PAGE']
    const ref = index.filter((r) => clean(r.cell[1]) === book && r.cell[2] === page)
    const month = String(Number(day.slice(5, 7))),
      year = day.slice(0, 4)
    if (
      f.PARCEL !== id ||
      (f.STATE && f.STATE !== 'NC') ||
      date(c[8]) !== day ||
      amount(c[9]) !== price ||
      !/^\d+$/.test(book) ||
      !/^\d+$/.test(page) ||
      ref.length !== 1 ||
      ref[0].cell[3] !== month ||
      ref[0].cell[4] !== year ||
      amount(ref[0].cell[8]) !== price ||
      history.some((h) => h.deed.book === book && h.deed.page === page)
    )
      throw invalidSourceRecord;
    // Historical state-route references lack a house and unit. They are not
    // situs candidates. Reject conflicting numbered streets and units.
    for (const raw of [c[2], f['PROPERTY ADDRESS']]) {
      if (!site.unit_identifier && /^SR \d+(?: OFF)?$/.test(clean(raw))) continue
      checkStreet(raw, site)
    }
    const sale = { ownership_transfer_date: day }
    const deed = { book, page }
    if (f['INSTRUMENT TYPE'] === 'WD' || (!f['INSTRUMENT TYPE'] && ref[0].cell[5] === 'WD'))
      deed.deed_type = 'Warranty Deed'
    // Only allocate positive consideration for a unique deed in the same publisher's sale report.
    // A zero, incomplete result or a multi-parcel deed still supports the transfer date.
    if (price > 0 && !f['MULTI-CARD PARCEL INDICATOR'] && !/MULTI|BULK|PACKAGE/.test(f['COMMENT LINE'])) {
      // An exact-price query with too few observations can fail in ITSNet's
      // statistics calculation. Retry a bounded price interval in the same year.
      // Still require one deed, one parcel and the original exact consideration.
      let margin = 0
      const report = () =>
        search(
          'check' + sid,
          {
            MinimumDateMonth: '1',
            MaximumDateMonth: '12',
            MinimumDateYear: year,
            MaximumDateYear: year,
            SalesPriceRangeBegin: String(Math.max(0, price - margin)),
            SalesPriceRangeEnd: String(price + margin),
          },
          'SalesReport',
        )
      let matches = await report()
      if (matches === null) {
        margin = 1000
        matches = await report()
        if (matches === null) throw Error('No complete deed allocation report')
      }
      const deedRows = matches.filter(
        (r) =>
          clean(r.cell[3]).replace(/^0+/, '') === book.replace(/^0+/, '') &&
          clean(r.cell[4]).replace(/^0+/, '') === page.replace(/^0+/, ''),
      )
      if (
        deedRows.length === 1 &&
        deedRows[0].cell[0].replace(/\(\d+\)$/, '') === id &&
        date(deedRows[0].cell[5]) === day &&
        amount(deedRows[0].cell[13]) === price &&
        matches.every(
          (r) => date(r.cell[5]).slice(0, 4) === year && Math.abs(amount(r.cell[13]) - price) <= margin,
        )
      )
        sale.purchase_price_amount = price
    }
    history.push({ sale, deed, f, name })
  }
  return history.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}
async function collect(id, read, load) {
  const p = await parcel(id, read, load)
  const history = await sales(p, read, load)
  if (!history.length) throw Error('No verified deed')
  return { ...p, history }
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
      /^check\d+form$/.test(name) &&
      req?.json &&
      json.SalesPriceRangeBegin === json.SalesPriceRangeEnd &&
      req.json.SalesPriceRangeBegin !== req.json.SalesPriceRangeEnd
    )
      return null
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
  const { property, site, history, key } = result
  await put('property', property, 'record')
  await put('normalized_address', site, 'record')
  await link('property_has_address', 'property', 'normalized_address')
  await locate(property.property_legal_description_text, 'record')
  await put(
    'file',
    {
      name: 'Davidson County parcel record ' + id,
      original_url: base + 'AppraisalCard.aspx?prid=' + key,
    },
    'record',
  )
  await link('property_has_file', 'property', 'file')
  for (const [i, h] of history.entries()) {
    const sale = await put('sales_history', h.sale, h.name, 'sales_history_' + i)
    await cite('sales_history', sale, 'salesdata')
    await cite('sales_history', sale, 'transactions')
    if (h.sale.purchase_price_amount != null)
      await cite('sales_history', sale, h.name.replace('sale', 'check'))
    if (i === 0) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["buildingdata","buildingstructuralelementsdata","buildingsubareasdata","landdata","locationcodedata","taxcodedata"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
