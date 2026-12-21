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
    throw Error('Incomplete ITSNet table')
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
    throw Error('Missing or ambiguous property address')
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
    if (site[k] !== other[k]) throw Error('Conflicting property address or unit')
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
    throw Error('Missing or ambiguous parcel')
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
    throw Error('Missing or conflicting parcel details')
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
    throw Error('Invalid deed date')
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
    throw Error('Incomplete or duplicate parcel sales')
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
      throw Error('Conflicting deed or sale')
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
  const { property, site, key, detail } = p
  const land = (await detail('LandData')).map((r) => r.cell)
  const buildings = p.count ? await detail('BuildingData') : []
  if (!land.length || buildings.length !== p.count || buildings.length > 1)
    throw Error('Missing land or ambiguous building(s)')
  const zones = [...new Set(land.map((r) => clean(r[2])).filter(Boolean))]
  if (zones.length === 1) property.zoning = zones[0]
  const building = buildings[0]
  let elements = [],
    areas = []
  if (building) {
    const b = building.cell
    const [bid, owner] = String(building.id).split('-')
    if (owner !== key || !/^\d+$/.test(bid) || b[0] !== '1') throw Error('Wrong building')
    checkStreet(b[8], site)
    property.property_type = 'Building'
    property.build_status = 'Improved'
    if (/^(?:16|17|18|19|20)\d\d$/.test(b[1])) property.property_structure_built_year = Number(b[1])
    if (/^(?:16|17|18|19|20)\d\d$/.test(b[2])) property.property_effective_built_year = Number(b[2])
    if (amount(b[3]) + amount(b[4]) !== amount(b[5])) throw Error('Invalid total area')
    if (amount(b[3]) > 0) property.area_under_air = String(amount(b[3]))
    if (amount(b[5]) > 0) property.total_area = String(amount(b[5]))
    if (b[9] === '01') {
      property.property_usage_type = 'Residential'
      if (land.some((l) => /^SFR\b/.test(clean(l[0])))) property.number_of_units = 1
    }
    elements = (await detail('BuildingStructuralElementsData', bid)).map((r) => r.cell)
    areas = (await detail('BuildingSubareasData', bid)).map((r) => r.cell)
  }
  const codes = (await detail('TaxCodeData')).map((r) => r.cell)
  const locations = (await detail('LocationCodeData')).map((r) => r.cell)
  const history = await sales(p, read, load)
  return { ...p, land, building: building?.cell, elements, areas, codes, locations, history }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only a Davidson parcel_id string')
  async function read(name, path, json) {
    const r = await tools.http.request(
      json ? { method: 'POST', url: base + path, json } : { method: 'GET', url: base + path },
    )
    if (r.status === 500 && /^check\d+form$/.test(name)) return null
    if (r.status !== 200) throw Error(name + ' HTTP ' + r.status)
    if (/__VIEWSTATE|__RequestVerificationToken|captcha|sessionid|access_token|password/i.test(r.text()))
      throw Error('Unexpected stateful page')
    await tools.capture.save(name, r)
    return r.text()
  }
  await collect(id, read, tools.cheerio.load)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
