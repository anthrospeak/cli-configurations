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
      throw Error('Missing or truncated bill search')
    for (const { id: key, cell: c } of data.rows) {
      if (c.length !== 9 || seen.has(key) || key !== c[0] + '/' + c[1] || !/^\d{4}\/\d+$/.test(key))
        throw Error('Invalid bill row')
      seen.add(key)
      const [parcel, ref] = String(c[7]).split(/<br\s*\/>/i)
      if (parcel !== id) continue // The public search also lists parcels sharing this prefix.
      if (ref && ((pin && ref !== pin) || !/^\d{4}-\d\d-\d\d-\d{4}[A-Z]?$/.test(ref)))
        throw Error('Conflicting bill PIN')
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
  if (!site || seen.size !== total) throw Error('No complete tax record for parcel')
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
      throw Error('Conflicting tax bill ' + b.name)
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
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only a Davidson parcel_id string')
  async function read(name, path, json) {
    const r = await tools.http.request(
      json ? { method: 'POST', url: base + path, json } : { method: 'GET', url: base + path },
    )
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
