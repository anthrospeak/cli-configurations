const base = 'https://tax.brunsco.net/ITSNet/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{3}[A-Z0-9]{5,9}$/.test(id)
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
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(
    ' ',
  )
function address(raw) {
  // ITSNet prints postal city before ZIP and taxing jurisdiction after ZIP.
  const line = clean(raw)
  const m = /^(\d+[A-Z]?) (.+?) (\d{5})(?:-(\d{4}))?(?: [A-Z .'-]+)?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[1]) || unknown.test(line) || /^(00000|99999)$/.test(m[3]))
    throw Error('Missing or ambiguous situs ' + line)
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const i = parts.findLastIndex((p) => suffixes.some((s) => s.toUpperCase() === p))
  if (
    i < 1 ||
    !/^[A-Z0-9 '-]+$/.test(parts.slice(0, i).join(' ')) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(parts.slice(0, i).join(' '))
  )
    throw invalidSourceRecord;
  const suffix = suffixes.find((s) => s.toUpperCase() === parts[i])
  const end = parts.slice(i + 1)
  const post = dir.test(end[0]) ? end.shift() : null
  let unit = null
  if (/^(UNIT|STE|APT|SUITE|#)$/.test(end[0])) {
    end.shift()
    unit = end.shift() || ''
  } else if (end[0]?.startsWith('#')) unit = end.shift().slice(1)
  if (unit !== null && !/^(?!0+$)[A-Z0-9-]+$/.test(unit)) throw invalidSourceRecord;
  const city = end.join(' ')
  if (!/^[A-Z][A-Z '-]+$/.test(city) || /\b(?:APT|STE|UNIT|SUITE)\b/.test(city))
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: parts.slice(0, i).join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city,
    postal_code: m[3],
    plus_four_postal_code: m[4] || null,
    county_name: 'Brunswick',
    state_code: 'NC',
    country_code: 'US',
    route_number: null,
  }
}
function checkStreet(raw, site) {
  if (!clean(raw)) return
  if (/\b\d{5}(?:-\d{4})?\b/.test(raw)) {
    if (JSON.stringify(address(raw)) !== JSON.stringify(site)) throw invalidSourceRecord;
    return
  }
  // Legacy rows sometimes end with a two-letter district code.
  const street = clean(
    [
      site.street_number,
      site.street_pre_directional_text,
      site.street_name,
      site.street_suffix_type,
      site.street_post_directional_text,
    ]
      .filter(Boolean)
      .join(' '),
  )
  // Some historic addresses clip the suffix to two characters. Only an exact
  // prefix ending within a suffix, on an exact parcel ID, can corroborate a full
  // site already printed on the current record for this parcel.
  const legacy = clean(raw)
  if (
    !site.unit_identifier &&
    !site.street_post_directional_text &&
    legacy.length === 19 &&
    street.startsWith(legacy) &&
    legacy.split(' ').length === street.split(' ').length &&
    legacy.split(' ').at(-1).length >= 2 &&
    street.length === legacy.length + 1
  )
    return
  const rest = legacy.slice(street.length)
  if (
    site.unit_identifier ||
    !clean(raw).startsWith(street) ||
    (rest && !/^ [A-Z]{2}$/.test(rest)) ||
    /^ (?:NE|NW|SE|SW)$/.test(rest)
  )
    throw invalidSourceRecord;
}
async function parcel(id, read, load) {
  // Use the latest year actually offered in the public search, excluding masked future assessments.
  const form = await read('years', 'RealEstateSearch')
  const years = load(form)('#TaxYear option')
    .toArray()
    .map((el) => el.attribs.value)
    .filter((x) => /^20\d\d$/.test(x))
  if (!years.length) throw invalidSourceRecord;
  const year = years.sort().pop()
  const html = await read('search', 'RealEstateSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const f = fields(html, load)
  const key = /PopulateTable\("SalesData", '\{~id~:~(\d+)~/.exec(html)?.[1]
  if (
    !key ||
    !html.includes('AppraisalCard.aspx?prid=' + key + "'") ||
    f['PARCEL NUMBER'] !== id ||
    !/^\d{12}$/.test(f.PIN) ||
    !f['LEGAL DESCRIPTION'] ||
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
  return { site, property, year, key, f, detail }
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
    if (!html.includes('PopulateTable("SalesSearch"')) throw Error('Missing sale search')
    const response = JSON.parse(
      await read(name, 'SalesSearch/GetSearchTableData', { Page: 1, NumRows: 100, Table }),
    )
    if (Table === 'SalesReport' && response.numRecords > response.rows?.length) return []
    return table(response)
  }
  const rows = await search('transactions', { MapSelection1: id }, 'SalesSearch')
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
    const ref = index.filter((r) => r.cell[1] === book && r.cell[2] === page)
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
    checkStreet(c[2], site)
    checkStreet(f['PROPERTY ADDRESS'], site)
    const sale = { ownership_transfer_date: day }
    const deed = { book, page }
    if (f['INSTRUMENT TYPE'] === 'WD') deed.deed_type = 'Warranty Deed'
    // Only allocate positive consideration for a unique deed in the same publisher's sale report.
    // A zero, incomplete result or a multi-parcel deed still supports the transfer date.
    if (price > 0 && !f['MULTI-CARD PARCEL INDICATOR'] && !/MULTI|BULK|PACKAGE/.test(f['COMMENT LINE'])) {
      // ITSNet can fail while computing statistics for a single month. A two-month
      // report provides the full comparison set. Verify the exact day and deed below.
      const low = Math.min(11, Number(month))
      const matches = await search(
        'check' + sid,
        {
          MinimumDateMonth: String(low),
          MaximumDateMonth: String(low + 1),
          MinimumDateYear: year,
          MaximumDateYear: year,
          SalesPriceRangeBegin: String(price),
          SalesPriceRangeEnd: String(price),
        },
        'SalesReport',
      )
      const deedRows = matches.filter((r) => r.cell[3] === book && r.cell[4] === page)
      if (
        deedRows.length === 1 &&
        deedRows[0].cell[0].replace(/\(\d+\)$/, '') === id &&
        date(deedRows[0].cell[5]) === day &&
        amount(deedRows[0].cell[13]) === price &&
        matches.every(
          (r) =>
            date(r.cell[5]).slice(0, 4) === year &&
            [low, low + 1].includes(Number(date(r.cell[5]).slice(5, 7))) &&
            amount(r.cell[13]) === price,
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
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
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
        lot: /^(?:L|LT|LOT)[- ]([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
      },
      source,
    )
    await link('property_has_location', 'property', 'location')
  }
  const { property, site, history, key } = result
  await put('property', property, 'search')
  await put('normalized_address', site, 'search')
  await link('property_has_address', 'property', 'normalized_address')
  await locate(property.property_legal_description_text, 'search')
  await put(
    'file',
    { name: 'Brunswick County parcel record ' + id, original_url: base + 'AppraisalCard.aspx?prid=' + key },
    'search',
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
