// The Treasurer appends a suffix slot and a check digit to the assessor APN.
const host = 'https://parcelinquirytreasurer.cochise.az.gov'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{7}[A-Z]?$/.test(id)
const request = (path, id, year) => ({
  method: 'GET',
  url: host + path,
  multiValueQueryString: { parcelNumber: [id], ...(year ? { taxYear: [year] } : {}) },
})
function text(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}
function rows(html) {
  const table = html.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/gi)
  if (table?.length !== 1) throw Error('Missing or ambiguous Treasurer table')
  return Array.from(table[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (m) =>
    Array.from(m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (cell) => text(cell[1])),
  )
}
function summary(html, id) {
  const parcel = /<title>Tax Summary - (\d{3}-\d{2}-\d{3}[0A-Z]\d)<\/title>/.exec(html)?.[1]
  const number = parcel?.replaceAll('-', '')
  if (
    !valid(id) ||
    number?.slice(0, -1) !== id.padEnd(9, '0') ||
    !text(html).includes('Parcel # Tax Year Status Billed Int/Fees Tax Paid Due')
  )
    throw invalidSourceRecord;
  const history = rows(html)
  if (
    !history.length ||
    history.length > 10 ||
    !text(html).includes('1 - ' + history.length + ' of ' + history.length + ' items') ||
    new Set(history.map((r) => r[1])).size !== history.length
  )
    throw Error('Missing, duplicated or incomplete tax years')
  for (const r of history) {
    if (
      r.length !== 7 ||
      r[0] !== parcel ||
      !/^20\d\d$/.test(r[1]) ||
      !/^\$[\d,]+\.\d\d$/.test(r[3]) ||
      !html.includes('/Reporting/TaxBill?parcelNumber=' + number + '&amp;taxYear=' + r[1] + '"')
    )
      throw invalidSourceRecord;
  }
  return { history, number, parcel }
}
function check(html, kind, parcel, year) {
  if (kind === 'bill') {
    if (
      !html.includes('COCHISE COUNTY PROPERTY TAX STATEMENT ' + year) ||
      !text(html).includes('Parcel #: ' + parcel + ' Roll #:') ||
      !html.includes('Situs Address:')
    )
      throw invalidSourceRecord;
  } else if (
    !html.includes('<title>Valuations - ' + parcel + '</title>') ||
    !html.match(/id="taxYear"[^>]*value="(\d{4})"/)?.[1] ||
    html.match(/id="taxYear"[^>]*value="(\d{4})"/)[1] !== year
  )
    throw invalidSourceRecord;
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const directions = /^(?:[NS][EW]?|[EW])$/
const suffixes = new Map(
  'Aly Ave Blvd Cir Ct Cv Cyn Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trl Way Walk Xing Pass Path Pt Row'
    .split(' ')
    .map((s) => [s.toUpperCase(), s]),
)
function address(raw, city = null, zip = null, unit = null) {
  let line = clean(raw).replace(/\./g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|MULTIPLE|VARIOUS|TBD|NONE|NULL|VACANT|UNADDRESSED|NOT AVAILABLE|NOT PROVIDED|REDACTED|WITHHELD|UNLOCATED|UNK|NA|N A|NO NAME|NO ADDRESS|NO SITUS|N\/A|UNAVAILABLE|NOT ASSIGNED|PO BOX|MISSING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const part = /\s+(?:#\s*|(?:APT|STE|UNIT|SUITE|LOT|SPACE|SPC|BLDG)\s+#?)([A-Z\d-]+)$/.exec(line)
  if (part) {
    if (unit && unit !== part[1]) throw invalidSourceRecord;
    unit = part[1]
    line = line.slice(0, part.index)
  }
  if (
    unit &&
    (!/^[A-Z\d]+(?:-[A-Z\d]+)*$/.test(unit) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|NULL|0+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const words = line.split(' ')
  const number = words.shift()
  const pre = words.length > 1 && directions.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.get(words.at(-1))
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|SPC|SPACE|BLDG|BOX|OR|AND)\b/.test(street) ||
    words.some((w) => suffixes.has(w)) ||
    (!suffix && /\d$/.test(street))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Cochise',
    state_code: 'AZ',
    country_code: 'US',
  }
}
function amount(value) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) throw Error('Invalid tax amount')
  return Number(value.replace(/[$,]/g, ''))
}
function valuation(html, tax) {
  const raw = text(html)
  const totals = /Primary \(LPV\): (\$[\d,]+) Secondary \(FCV\): (\$[\d,]+)/.exec(raw)
  if (!totals || !raw.includes('Value Type Value Ratio Exempt Net Assessed'))
    throw Error('Valuation headings missing')
  const lines = rows(html)
  if (
    lines.some(
      (r) =>
        r.length !== 8 ||
        !['Primary', 'Secondary'].includes(r[0]) ||
        !['Land', 'Improvements'].includes(r[3]),
    )
  )
    throw Error('Unexpected valuation detail')
  const primary = lines.filter((r) => r[0] === 'Primary'),
    secondary = lines.filter((r) => r[0] === 'Secondary')
  const sum = (part, col) => part.reduce((total, row) => total + amount(row[col]), 0)
  if (
    !primary.length ||
    !secondary.length ||
    sum(primary, 7) !== amount(totals[1]) ||
    sum(secondary, 7) !== amount(totals[2]) ||
    amount(totals[1]) !== tax.property_taxable_value_amount
  )
    throw invalidSourceRecord;
  tax.property_exemption_amount = sum(primary, 6)
  tax.property_assessed_value_amount = sum(primary, 7) + tax.property_exemption_amount
  tax.property_market_value_amount = sum(secondary, 4)
  for (const [label, k] of [
    ['Land', 'property_land_amount'],
    ['Improvements', 'property_building_amount'],
  ]) {
    const detail = secondary.filter((r) => r[3] === label)
    if (detail.length) tax[k] = sum(detail, 4)
  }
}
function statement(html, year, billed) {
  const sites = Array.from(
    html.matchAll(/Situs Address:\s*<\/span>\s*<span[^>]*>([^<]*)<\/span>/gi),
  )
  if (sites.length !== 1) throw Error('Missing or repeated bill situs')
  const line = clean(text(sites[0][1]))
  const zip = /^(.+) (85\d{3})$/.exec(line)
  const site = address(zip ? zip[1] : line, null, zip?.[2] ?? null)
  const raw = text(html)
  const prices =
    /Taxable Value: Tax Rate Per \$100 Taxable Value: Total Tax: Special District: LESS: State Aid: TOTAL DUE: ((?:\$[\d,.]+ ){8}\$[\d,.]+)/.exec(
      raw,
    )
  if (!prices || !raw.includes('calendar year January 1 - December 31'))
    throw invalidSourceRecord;
  const amounts = prices[1].split(' ').map(amount)
  if (amounts[8] !== amount(billed)) throw invalidSourceRecord;
  return {
    site,
    tax: {
      tax_year: Number(year),
      period_start_date: year + '-01-01',
      period_end_date: year + '-12-31',
      monthly_tax_amount: null,
      yearly_tax_amount: amount(billed),
      property_building_amount: null,
      property_taxable_value_amount: amounts[3],
      millage_rate: Math.round(amounts[4] * 10000) / 1000,
    },
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  const id = docs.find((c) => c.name === 'summary')?.request.multiValueQueryString
    ?.parcelNumber?.[0]
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = (type, node, key) =>
    link(type + '_has_source_http_request', node, 'source_http_request_' + key)
  async function evidence(name, req) {
    const c = docs.find((c) => c.name === name)
    const q = c?.request?.multiValueQueryString
    if (
      !input.capture_documents?.[name] ||
      c?.request?.url !== req.url ||
      c.request.method !== 'GET' ||
      Object.keys(q).length !== Object.keys(req.multiValueQueryString).length ||
      Object.entries(req.multiValueQueryString).some(
        ([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v),
      )
    )
      throw Error('Wrong Treasurer capture ' + name)
    const key = 'source_http_request_' + name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    const file = 'file_' + name
    await writeJson(file, {
      name: 'Cochise County Treasurer ' + id + ' ' + name,
      original_url:
        req.url +
        '?' +
        Object.entries(q)
          .map(([k, v]) => k + '=' + v[0])
          .join('&'),
    })
    await source('file', file, name)
    return readCapture(name)
  }
  const page = await evidence('summary', request('/Parcel/TaxSummary', id))
  const { history, number, parcel } = summary(page, id)
  if (docs.length !== 1 + history.length * 2) throw Error('Unexpected Treasurer capture count')
  const legal = text(
    /<fieldset class="legalblock">[\s\S]*?<\/legend>([\s\S]*?)<\/fieldset>/.exec(page)?.[1] ?? '',
  )
  const location = { block: null, lot: null, section: null, range: null, township: null }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  // Preserve subdivision units in the plat name, never as dwelling units.
  if (legal && !/\.\.\./.test(legal)) {
    const plat = /^([A-Z][A-Z0-9 '-]*?) (?:[NSWE] \d+' OF |ALL OF )?LOTS? (.+)$/.exec(
      legal.replace(/\s+/g, ' '),
    )
    if (plat && !/\b(?:PCL|POR|SEC|PTN|BEG|SURFACE)\b/.test(plat[1])) {
      property.subdivision = plat[1]
      location.block = /\bBLK ([A-Z0-9]+)\b/.exec(plat[2])?.[1] ?? null
      location.lot = /^(\d+)(?: BLK [A-Z0-9]+)?$/.exec(plat[2])?.[1] ?? null
    }
    location.section = /\bSEC (\d{1,2})\b/.exec(legal)?.[1] ?? null
    if (/\bAFFIXED\/\d{4} - \d{4}\b/.test(legal)) {
      property.property_type = 'ManufacturedHome'
    }
  }
  await writeJson('property', property)
  await writeJson('location', location)
  await source('property', 'property', 'summary')
  await source('location', 'location', 'summary')
  await link('property_has_location', 'property', 'location')
  await link('property_has_file', 'property', 'file_summary')
  let site
  for (const [, year, , billed] of history) {
    const bill = 'bill' + year,
      values = 'values' + year,
      node = 'tax_' + year
    const b = await evidence(bill, request('/Reporting/TaxBill', number, year))
    const v = await evidence(values, request('/Parcel/Valuations', number, year))
    check(b, 'bill', parcel, year)
    check(v, 'values', parcel, year)
    const result = statement(b, year, billed)
    if (site && JSON.stringify(result.site) !== JSON.stringify(site))
      throw invalidSourceRecord;
    if (!site) {
      site = result.site
      await writeJson('normalized_address', site)
      await link('property_has_address', 'property', 'normalized_address')
      await writeJson('tax_authority', {
        authority_name: 'Cochise County Treasurer',
        authority_category: 'County',
        authority_account_identifier: null,
      })
      await link('property_has_tax_authority', 'property', 'tax_authority')
    }
    await source('normalized_address', 'normalized_address', bill)
    await source('tax_authority', 'tax_authority', bill)
    valuation(v, result.tax)
    await writeJson(node, result.tax)
    await link('property_has_tax', 'property', node)
    for (const key of ['summary', bill, values]) {
      await source('tax', node, key)
      await link('tax_has_file', node, 'file_' + key)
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
