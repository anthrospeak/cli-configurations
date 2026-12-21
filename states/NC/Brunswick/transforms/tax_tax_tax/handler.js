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
async function collect(id, read, load) {
  const form = await read('search', 'TaxBillSearch/GetSearchTablePartial/', {
    ParcelNumber: id,
    ParcelSearch: 'true',
  })
  if (!form.includes('PopulateTable("TaxBillSearch"')) throw Error('Expected tax bill search')
  const rows = table(
    JSON.parse(
      await read('bills', 'TaxBillSearch/GetSearchTableData', {
        Page: 1,
        NumRows: 100,
        Table: 'TaxBillSearch',
      }),
    ),
  )
  if (!rows.length) throw invalidSourceRecord;
  rows.sort((a, b) => Number(b.cell[0]) - Number(a.cell[0]))
  const site = address(rows[0].cell[8])
  const taxes = []
  let legal
  for (const row of rows) {
    const [year, bill, account, , levy, , discovery, description, street] = row.cell
    if (
      !/^(19|20)\d\d$/.test(year) ||
      !/^\d+$/.test(bill) ||
      row.id !== year + '/' + bill ||
      discovery ||
      taxes.some((t) => t.tax_year === Number(year)) ||
      (description && description.split(/<br\s*\/?>/i)[0] !== id)
    )
      throw invalidSourceRecord;
    const key = 'bill' + year
    const html = await read(key, 'TaxBillSearch/ViewTaxBill', { taxYear: year, billNumber: bill })
    const b = fields(html, load)
    if (
      b['PARCEL NUMBER'] !== id ||
      b['ACCOUNT NUMBER'] !== account ||
      b['YEAR-BILL NUMBER'] !== year + '-' + bill ||
      amount(b['ORIGINAL LEVY']) !== amount(levy) ||
      (description && b.PIN && description.split(/<br\s*\/?>/i)[1] !== b.PIN)
    )
      throw invalidSourceRecord;
    checkStreet(street, site)
    if (!taxes.length) legal = b['LEGAL DESCRIPTION'] || null
    const tax = {
      tax_year: Number(year),
      yearly_tax_amount: amount(levy),
      property_building_amount: amount(b['BUILDING VALUE']),
      property_land_amount: amount(b['LAND VALUE']),
      property_taxable_value_amount: amount(b['NET TAXABLE VALUATION']),
      property_exemption_amount: amount(b.EXEMPTION),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Parcel Value Total can include deferred value. Total Valuation is the
    // pre-exemption base on real-only bills, not a statement of market value.
    if (
      amount(b['PERSONAL VALUE']) === 0 &&
      amount(b['TOTAL VALUATION']) === tax.property_taxable_value_amount + tax.property_exemption_amount &&
      amount(b['TOTAL VALUATION']) === amount(b['TAXABLE VALUE'])
    ) {
      tax.property_assessed_value_amount = amount(b['TOTAL VALUATION'])
    }
    taxes.push(tax)
  }
  return { site, legal, taxes }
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
  const { site, legal, taxes } = result
  await put(
    'property',
    { parcel_identifier: id, property_legal_description_text: legal, property_type: 'LandParcel' },
    'bill' + taxes[0].tax_year,
  )
  await put('normalized_address', site, 'bills')
  await link('property_has_address', 'property', 'normalized_address')
  await locate(legal, 'bill' + taxes[0].tax_year)
  await put(
    'file',
    { name: 'Brunswick County tax bills ' + id, original_url: base + 'TaxBillSearch/Parcel?id=' + id },
    'search',
  )
  await link('property_has_file', 'property', 'file')
  for (const tax of taxes) {
    const key = await put('tax', tax, 'bill' + tax.tax_year, 'tax_' + tax.tax_year)
    await cite('tax', key, 'bills')
    await link('tax_has_file', key, 'file')
    await link('property_has_tax', 'property', key)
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
