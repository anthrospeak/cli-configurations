const root = 'https://bttaxpayerportal.com/ITSPublicMO/'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{8}$/.test(id)
function selection(data, id) {
  if (data.numRecords !== 1 || data.rows?.length !== 1 || data.total !== 1)
    throw invalidSourceRecord;
  const { cell, id: key } = data.rows[0]
  const year = cell[6],
    pin = cell[5]
  const path = 'AppraisalCard.aspx?id=' + key
  if (
    cell[4] !== id ||
    !/^20\d\d$/.test(year) ||
    !/^\d{12}$/.test(pin) ||
    key !== id + '/' + year ||
    !cell[7].includes("href='" + root + path + "'") ||
    !cell[2]?.trim()
  )
    throw invalidSourceRecord;
  return { pin, year, key, street: cell[2] }
}
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  GROVE: 'Grv',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit) && secondary[2] !== clean(unit).replace(/^#/, ''))
    throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    (clean(city) && typeof city !== 'string') ||
    (clean(city) && !/^[A-Z][A-Z '-]*$/.test(clean(city))) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    (clean(zip) && !/^\d{5}(?:-?\d{4})?$/.test(zip)) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city) || null,
    state_code: state,
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Moore's two-page appraisal cards use positioned text in separate Flate streams.
// Read only printable text in the labeled card sections, never the photo stream.
function pages(bytes) {
  const pdf = binary(bytes),
    out = []
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete card')
  for (const m of pdf.matchAll(/<<\/Length (\d+) 0 R\s*\/Filter \/FlateDecode >>\s*stream\r?\n/g)) {
    const pos = m.index + m[0].length
    const end = pdf.indexOf('endstream', pos)
    if (end < pos) throw Error('Missing end of page')
    const length = Number(pdf.slice(end).match(/^endstream\s+endobj\s+\d+ 0 obj\s+(\d+)\s+endobj/)?.[1])
    if (!length || Math.abs(end - pos - length) > 2) throw Error('Bad page length')
    const page = inflate(bytes.slice(pos, pos + length))
    const values = []
    for (const [, x, y, v] of page.matchAll(/([\d.]+) ([\d.]+) Td \((.*?)\) Tj/g)) {
      if (v.trim())
        values.push({
          x: Math.round(Number(x)),
          y: Math.round(Number(y)),
          v: clean(v.replace(/\\([()\\])/g, '$1')),
        })
    }
    const cell = (y, min, max, separator = ' ') =>
      values
        .filter((t) => t.y === y && t.x >= min && t.x < max)
        .sort((a, b) => a.x - b.x)
        .map((t) => t.v)
        .join(separator)
    out.push({ values, cell })
  }
  if (
    out.length !== 2 ||
    out.some(({ values }, i) => !values.some((t) => t.v === 'PAGE ' + (i + 1) + ' OF 2'))
  )
    throw Error('Expected one complete two-page Moore card')
  return out
}
function amount(text) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) throw Error('Invalid amount ' + text)
  return Number(text.replace(/,/g, ''))
}
function iso(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (!m) throw Error('Incomplete date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (d <= '1900-01-01' || new Date(d).toISOString().slice(0, 10) !== d) throw invalidSourceRecord;
  return d
}
async function mapPreparedRecord({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = (name) => caps.find((c) => c.name === name)?.request
  const id = req('search')?.json?.ParcelNumber
  if (
    caps.length < 7 ||
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  async function check(name, path, params, get = false) {
    const r = req(name),
      q = get ? r?.multiValueQueryString : r?.json
    if (
      r?.url !== root + path ||
      r.method !== (get ? 'GET' : 'POST') ||
      Object.keys(q || {}).length !== Object.keys(params).length ||
      Object.keys(params).some((k) => JSON.stringify(q[k]) !== JSON.stringify(params[k]))
    )
      throw Error('Conflicting request ' + name)
    await writeJson('source_http_request_' + name, r)
  }
  await check('search', 'BasicSearch/GetSearchTablePartial', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'false',
  })
  if (!(await readCapture('search')).includes('id="BasicSearch"')) throw Error('Missing search table')
  await check('table', 'BasicSearch/GetSearchTableData', { Page: 1, NumRows: 25, Table: 'BasicSearch' })
  const table = JSON.parse(await readCapture('table'))
  const { year, key, pin, street } = selection(table, id)
  await check('detail', 'BasicSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const html = await readCapture('detail')
  const ref = /PopulateTable\("SalesData", '\{~id~:~(\d+)~\}'\)/.exec(html)?.[1]
  if (!ref) throw Error('Missing history reference')
  await check('history', 'Base/StaticTableData', {
    Page: 1,
    Table: 'SalesData',
    PostData: JSON.stringify({ id: ref }),
  })
  const history = JSON.parse(await readCapture('history'))
  if (!Array.isArray(history.rows) || history.rows.length !== history.numRecords)
    throw invalidSourceRecord;
  await check('card', 'AppraisalCard.aspx', { id: [key] }, true)
  const [{ cell: a, values }, { cell: b }] = pages(readCaptureBytes('card'))
  const text = clean(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/gi, '&'),
  )
  const detailStreet = /PROPERTY INFORMATION .*?ADDRESS : (.*?) LOCATION INFORMATION/.exec(text)?.[1]
  const legal = /LEGAL DESCRIPTION (.*?) SALES INFORMATION/.exec(text)?.[1]
  const site = { ...address(street, null, 'NC', null), county_name: 'Moore' }
  if (
    a(586, 670, 930) !== 'MOORE CO. NC PROPERTY CARD' ||
    a(583, 70, 170) !== id ||
    a(567, 47, 170) !== pin ||
    a(577, 700, 720) !== year ||
    b(585, 60, 180) !== id ||
    b(585, 740, 772) !== year ||
    !text.includes('PARCEL NUMBER ' + id + ' ACCOUNT NUMBER') ||
    !values.some((t) => t.v.includes('PRID:' + ref + ' '))
  )
    throw invalidSourceRecord;
  if (
    !legal ||
    a(550, 486, 665) !== legal ||
    a(586, 486, 665) !== 'SITUS:' ||
    a(577, 486, 665) !== clean(street) ||
    detailStreet !== clean(street) ||
    b(584, 773, 1000) !== clean(street) ||
    a(409, 575, 643) ||
    a(568, 486, 665)
  )
    throw invalidSourceRecord;
  const assessments = []
  for (const [x, end] of [
    [680, 818],
    [850, 1000],
  ]) {
    const yearLabel = a(431, x, end)
    const y = Number(/^VALUE SUMMARY (20\d\d)$/.exec(yearLabel)?.[1])
    if (y !== Number(year) - assessments.length) throw invalidSourceRecord;
    const value = (row) => amount(a(row, x + 70, end))
    const [land, building, other, market, assessed, taxable] = [420, 409, 399, 388, 366, 345].map(value)
    if (land + building + other !== market) throw Error('Appraisal components disagree')
    assessments.push({
      tax_year: y,
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: market,
      property_assessed_value_amount: assessed,
      property_taxable_value_amount: taxable,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
  }
  const current = assessments[0]
  for (const [label, value] of [
    ['MARKET', current.property_market_value_amount],
    ['LAND', current.property_land_amount],
    ['BUILDING', current.property_building_amount],
    ['ASSESSED', current.property_assessed_value_amount],
    ['OBXF', amount(a(399, 750, 818))],
  ]) {
    const raw = new RegExp('\\b' + label + ' : ([,0-9]+)').exec(text)?.[1]
    if (amount(raw) !== value) throw invalidSourceRecord;
  }
  const sales = []
  const rows = new Map()
  for (const { cell } of history.rows) {
    const [, book, page, month, y] = cell
    const k = book + '/' + page
    if (rows.has(k) || !/^\d{4}$/.test(y) || !(Number(month) >= 1 && Number(month) <= 12))
      throw invalidSourceRecord;
    rows.set(k, cell)
  }
  if (a(323, 775, 1000) !== 'SALE DATE BOOK PAGE SALE PRICE VALID') throw invalidSourceRecord;
  for (const y of [
    ...new Set(values.filter((t) => t.x >= 775 && t.y > 228 && t.y < 320).map((t) => t.y)),
  ].sort((a, b) => b - a)) {
    const date = iso(a(y, 775, 823)),
      book = a(y, 823, 864),
      page = a(y, 864, 900),
      price = amount(a(y, 900, 960)),
      flag = a(y, 960, 999)
    const cell = rows.get(book + '/' + page)
    if (
      !cell ||
      date.slice(0, 4) !== cell[4] ||
      Number(date.slice(5, 7)) !== Number(cell[3]) ||
      price !== amount(cell[8]) ||
      { Y: 'Qualified', N: 'Unqualified' }[flag] !== cell[6]
    )
      throw invalidSourceRecord;
    rows.delete(book + '/' + page)
    const facts = { ownership_transfer_date: date }
    // Nonqualified amounts can represent an entire multi-lot instrument.
    if (price > 0 && flag === 'Y' && !/MULTI|PARCELS|TRACTS|LOTS|\bAND\b|&/.test(legal))
      facts.purchase_price_amount = price
    sales.push({ book, page, facts })
  }
  if (sales.length !== Math.min(8, history.numRecords)) throw invalidSourceRecord;
  const deed = /DEED DATE : ([\d/]+) DEED BOOK\/PAGE : (\w+) \/ (\w+)/.exec(text)
  if (
    deed &&
    !sales.some(
      (s) =>
        s.facts.ownership_transfer_date === iso(deed[1]) && s.book === deed[2] && s.page === deed[3],
    )
  )
    throw invalidSourceRecord;
  const livable = b(475, 390, 500)
  const yearBuilt = /^(\d{4}) \/(?: (\d{4}))?$/.exec(b(518, 125, 270))
  // Some vacant-land cards print the living-unit label with no value.
  const unitCell = a(399, 68, 260)
  const vacant = a(409, 68, 260) === 'R00-RES VACANT' && !yearBuilt && !livable
  const units = vacant && !unitCell && a(399, 10, 68) === 'LVG UNITS:' ? null : amount(unitCell)
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: yearBuilt ? 'Building' : 'LandParcel',
  }
  if (a(420, 68, 260) === 'R-RESIDENTIAL') prop.property_usage_type = 'Residential'
  if (current.property_market_value_amount > current.property_land_amount) prop.build_status = 'Improved'
  if (yearBuilt) prop.property_structure_built_year = Number(yearBuilt[1])
  if (yearBuilt?.[2]) prop.property_effective_built_year = Number(yearBuilt[2])
  if (units > 0) prop.number_of_units = units
  if (livable) prop.livable_floor_area = String(amount(livable))
  if (a(568, 208, 330, '')) prop.zoning = a(568, 208, 330, '')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const cite = (type, k, source) =>
    link(type + '_has_source_http_request', k, 'source_http_request_' + source)
  async function put(type, data, k = type, source = 'card') {
    await writeJson(k, data)
    await cite(type, k, source)
    return k
  }
  await put('property', prop)
  for (const name of ['search', 'table', 'detail']) await cite('property', 'property', name)
  await put('normalized_address', site)
  for (const name of ['table', 'detail']) await cite('normalized_address', 'normalized_address', name)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    township: /TOWNSHIP: (.*?) (?:CITY:|ROADS:|FIRE:|UTILITIES:|TOPO:)/.exec(text)?.[1] || null,
    lot: /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
  })
  await cite('location', 'location', 'detail')
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Moore County property card ' + key,
    original_url: root + 'AppraisalCard.aspx?id=' + key,
  })
  // The parcel's SalesData table corroborates the card PRID and its transfer panel.
  await cite('file', 'file', 'history')
  await link('property_has_file', 'property', 'file')
  // The building computation on page two is only for the current roll.
  if (yearBuilt) {
    current.building_replacement_cost_amount = amount(b(540, 390, 500))
    current.building_depreciated_value_amount = amount(b(518, 390, 500))
    if (current.building_depreciated_value_amount !== current.property_building_amount)
      throw Error('Conflicting building valuation')
  }
  if (!html.includes(root + 'TaxBillSearch/Parcel?id=' + id + "'"))
    throw invalidSourceRecord;
  await check('billsearch', 'TaxBillSearch/GetSearchTablePartial', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'true',
  })
  await check('bills', 'TaxBillSearch/GetSearchTableData', {
    Page: 1,
    NumRows: 25,
    Table: 'PayTaxBills',
  })
  const billSearch = await readCapture('billsearch')
  if (!billSearch.includes('PayTaxBills') || !billSearch.includes('Original Levy'))
    throw Error('Missing levy table')
  const bills = JSON.parse(await readCapture('bills'))
  if (
    !Array.isArray(bills.rows) ||
    bills.rows.length !== bills.numRecords ||
    bills.total > 1 ||
    caps.length !== 7 + 2 * bills.rows.length
  )
    throw invalidSourceRecord;
  const index = new Map(assessments.map((v) => [v.tax_year, v]))
  const sources = new Map()
  const cents = (raw) => {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(raw)) throw Error('Invalid levy')
    return Number(raw.replace(/[,.]/g, ''))
  }
  const linkFile = await put(
    'file',
    { name: 'Moore County tax bills ' + id, original_url: root + 'TaxBillSearch/Parcel?id=' + id },
    'file_bills',
    'bills',
  )
  await cite('file', linkFile, 'billsearch')
  await link('property_has_file', 'property', linkFile)
  for (const [i, row] of bills.rows.entries()) {
    const [taxYear, billNumber, account, , desc, levy] = row.cell
    const [parno, billPin, situs] = desc.split(/<br\s*\/>/i)
    const y = Number(taxYear)
    if (
      !/^20\d\d$/.test(taxYear) ||
      !/^\d+$/.test(billNumber) ||
      row.id !== taxYear + '/' + billNumber ||
      sources.has(y) ||
      parno !== id ||
      (billPin && billPin !== pin) ||
      clean(situs) !== clean(street)
    )
      throw invalidSourceRecord;
    const name = 'bill' + i,
      district = 'levy' + i
    await check(name, 'TaxBillSearch/ViewTaxBill', { taxYear, billNumber })
    const body = await readCapture(name)
    const bill = clean(body.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' '))
    const data = /PopulateTable\("TaxDistrictsData", '(\{~id~:~\d+~,~billedbycounty~:~true~\})'\)/.exec(
      body,
    )?.[1]
    if (
      !data ||
      !bill.includes('ACCOUNT NUMBER : ' + account + ' ') ||
      !bill.includes(
        'YEAR-BILL NUMBER : ' +
          taxYear +
          '-' +
          billNumber +
          ' PARCEL NUMBER : ' +
          id +
          ' PIN ID# : ' +
          (billPin ? billPin + ' ' : '') +
          'ESCROW :',
      ) ||
      !bill.includes('ORIGINAL LEVY : ' + levy + ' ')
    )
      throw invalidSourceRecord;
    const field = (label) => amount(new RegExp('\\b' + label + ' : ([,0-9]+) ').exec(bill)?.[1])
    if (field('PERSONAL VALUE') !== 0) throw Error('Mixed personal and real property')
    const building = field('BUILDING VALUE'),
      land = field('LAND VALUE'),
      other = field('OUTBUILDING VALUE'),
      total = field('PARCEL VALUE TOTAL')
    if (land + building + other !== total || total !== field('TOTAL VALUATION'))
      throw Error('Conflicting tax values ' + taxYear)
    await check(district, 'Base/StaticTableData', {
      Page: 1,
      Table: 'TaxDistrictsData',
      PostData: data.replace(/~/g, '"'),
    })
    const districts = JSON.parse(await readCapture(district))
    if (
      !districts.rows?.length ||
      districts.rows.length !== districts.numRecords ||
      districts.footerData?.[1] !== levy ||
      districts.rows.reduce((sum, r) => sum + cents(r.cell[1]), 0) !== cents(levy)
    )
      throw invalidSourceRecord;
    const v = index.get(y) ?? {
      tax_year: y,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const fields = {
      property_land_amount: land,
      property_building_amount: building,
      property_taxable_value_amount: field('NET TAXABLE VALUATION'),
      property_exemption_amount: field('EXEMPTION'),
    }
    if (Object.entries(fields).some(([k, val]) => v[k] != null && v[k] !== val))
      throw Error('Appraisal and bill disagree')
    Object.assign(v, fields)
    // Use original ad valorem charges only. Never report the remaining balance or a discount as tax.
    if (
      districts.rows.every(
        (r) =>
          cents(r.cell[1]) === 0 || /^(?:COUNTY|ALS|[A-Z ]+ CITY|[A-Z ]+ FIRE)$/.test(clean(r.cell[0])),
      )
    )
      v.yearly_tax_amount = cents(levy) / 100
    index.set(y, v)
    sources.set(y, {
      name,
      district,
      account,
      county: districts.rows.some((r) => clean(r.cell[0]) === 'COUNTY'),
    })
  }
  let authority = false
  for (const v of index.values()) {
    const s = sources.get(v.tax_year)
    const cardYear = assessments.includes(v)
    const k = await put('tax', v, 'tax_' + v.tax_year, cardYear ? 'card' : s.name)
    await link('property_has_tax', 'property', k)
    if (v === current) await cite('tax', k, 'detail')
    if (cardYear) await link('tax_has_file', k, 'file')
    if (s) {
      if (cardYear) await cite('tax', k, s.name)
      await cite('tax', k, s.district)
      await cite('tax', k, 'bills')
      await link('tax_has_file', k, linkFile)
      if (!authority && s.county) {
        await put(
          'tax_authority',
          {
            authority_name: 'Moore County',
            authority_category: 'County',
            authority_account_identifier: s.account,
          },
          'tax_authority',
          s.name,
        )
        await cite('tax_authority', 'tax_authority', s.district)
        await link('tax_has_authority', k, 'tax_authority')
        await link('property_has_tax_authority', 'property', 'tax_authority')
        authority = true
      }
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
