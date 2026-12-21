// These county reports have text layers. Read their exact digits, including
// cents and APN zeros. QuickJS has no zlib. Decode only the bounded Flate
// streams used by these reports, failing closed on other PDF layouts.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Unsupported report compression')
  let bit = 16
  function bits(count) {
    const i = bit >> 3
    const n = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> (bit & 7)
    bit += count
    if (bit > (bytes.length - 4) * 8) throw Error('Truncated report stream')
    return n & ((1 << count) - 1)
  }
  // Canonical Huffman codes, grouped by bit length (RFC 1951).
  function decoder(lengths) {
    const codes = []
    let next = 0
    for (let width = 1; width <= 15; width++) {
      next <<= 1
      codes[width] = []
      lengths.forEach((length, symbol) => {
        if (length === width) codes[width][next++] = symbol
      })
    }
    return () => {
      let code = 0
      for (let width = 1; width <= 15; width++) {
        code = code * 2 + bits(1)
        if (codes[width][code] !== undefined) return codes[width][code]
      }
      throw Error('Invalid compressed code')
    }
  }
  function tables(type) {
    if (type === 1)
      return [
        decoder(
          Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
        ),
        decoder(Array(32).fill(5)),
      ]
    if (type !== 2) throw Error('Unsupported compression block')
    const literals = bits(5) + 257,
      distances = bits(5) + 1,
      count = bits(4) + 4
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
    const sizes = Array(19).fill(0)
    for (let i = 0; i < count; i++) sizes[order[i]] = bits(3)
    const read = decoder(sizes)
    const lengths = []
    while (lengths.length < literals + distances) {
      const symbol = read()
      if (symbol < 16) lengths.push(symbol)
      else {
        const repeat = symbol === 16 ? bits(2) + 3 : symbol === 17 ? bits(3) + 3 : bits(7) + 11
        const value = symbol === 16 ? lengths[lengths.length - 1] : 0
        for (let n = 0; n < repeat; n++) lengths.push(value)
      }
    }
    return [decoder(lengths.slice(0, literals)), decoder(lengths.slice(literals))]
  }

  const bases = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ]
  const output = []
  let last
  do {
    last = bits(1)
    const [literal, distance] = tables(bits(2))
    for (;;) {
      if (output.length > 1048576) throw Error('Report page too large')
      const code = literal()
      if (code === 256) break
      if (code < 256) {
        output.push(code)
        continue
      }
      if (code > 285) throw Error('Invalid match length')
      const index = code - 257
      const length = bases[index] + bits(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const offset = d < 4 ? d + 1 : ((2 + (d & 1)) << extra) + 1 + bits(extra)
      if (offset > output.length || d >= 30) throw Error('Invalid match offset')
      for (let j = 0; j < length; j++) output.push(output[output.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of output) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  const checksum = bytes.slice(-4).reduce((n, v) => n * 256 + v, 0)
  if (checksum !== b * 65536 + a) throw Error('Bad report checksum')
  return binaryString(output)
}

function binaryString(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.slice(i, i + 4096))
  return text
}

function* reportPages(bytes) {
  const pdf = binaryString(bytes)
  const pageIds = new Set(Array.from(pdf.matchAll(/\/Contents\s+(\d+) 0 R/g), (m) => m[1]))
  if (
    !pdf.startsWith('%PDF-') ||
    !/%%EOF\s*$/.test(pdf) ||
    pageIds.size !== (pdf.match(/\/Type\s*\/Page\b/g) ?? []).length ||
    pageIds.size !== Number(/\/Count\s+(\d+)/.exec(pdf)?.[1])
  )
    throw Error('Missing or incomplete report pages')
  const streams =
    /(\d+) 0 obj\s*<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g
  for (const match of pdf.matchAll(streams)) {
    if (!pageIds.delete(match[1])) continue
    const start = match.index + match[0].length
    yield inflate(bytes.slice(start, start + Number(match[2])))
  }
  if (pageIds.size) throw Error('Unsupported assessment report page')
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:[0 -]+|UNK(?:NOWN)?|N\/?A|NULL|NONE|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|STREET)|UNASSIGNED|UNNAMED|VACANT|TBD|VARIOUS|UNDISCLOSED|REDACTED|WITHHELD|NOT PROVIDED|NO SITE ADDRESS)$/
function address(number, name, suffix, unit, city, zip, plus) {
  if (
    !/^[1-9]\d*(?:-\d+| [13]\/[24]|[A-Z])?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    /^(?:P\.?\s*O\.? BOX|POST OFFICE BOX|GENERAL DELIVERY)\b|#|\b(?:UNIT|APT|STE|SUITE)\b/.test(
      name,
    ) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    (unit && (missing.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) ||
    (zip && !/^9[0-5]\d{3}$/.test(zip)) ||
    (plus && (!zip || !/^\d{4}$/.test(plus)))
  )
    throw invalidSourceRecord;
  const words = name.split(' ')
  const pre = words.length > 1 && /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  return {
    street_number: number,
    street_name: words.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Contra Costa',
    state_code: 'CA',
    postal_code: zip || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    country_code: 'US',
    route_number: null,
  }
}
// The county stamps the property values over a common form. Confirm the
// printed fiscal dates on that form independently of the bill number.
function readBill(bytes, id) {
  const pages = [...reportPages(bytes)]
  if (
    pages.length !== 2 ||
    !pages[0].includes('/Xf1 Do') ||
    !pages[1].includes('/Xf2 Do') ||
    pages[1].includes('Tj')
  )
    throw Error('Unexpected bill layout')
  const raw = binaryString(bytes)
  const formId = /\/Xf1 (\d+) 0 R/.exec(raw)?.[1]
  const form = Array.from(
    raw.matchAll(
      /(\d+) 0 obj <<\/Subtype\/Form\/Filter\/FlateDecode[^\n]+?\/Length (\d+)\/BBox[^\n]+stream\r?\n/g,
    ),
  ).find((m) => m[1] === formId)
  if (!form) throw Error('Unsupported secured bill form')
  const start = form.index + form[0].length
  const labels = Array.from(
    inflate(bytes.slice(start, start + Number(form[2]))).matchAll(/\(([^()]*)\)/g),
    (m) => (m[1] === 'en-US' ? '' : m[1]),
  )
    .join('')
    .replace(/\s+/g, ' ')
  const period = /FISCAL YEAR JULY 1, (\d{4}) TO JUNE 30, (\d{4}) SECURED PROPERTY TAX BILL/.exec(
    labels,
  )
  if (
    !period ||
    +period[2] !== +period[1] + 1 ||
    !labels.includes('CONTRA COSTA COUNTY TREASURER-TAX COLLECTOR') ||
    !labels.includes('PROPERTY ADDRESS')
  )
    throw invalidSourceRecord;
  const year = +period[1]
  const cells = Array.from(
    pages[0].matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm\r?\n\((.*?)\)Tj/g),
    (m) => ({ x: +m[1], y: +m[2], text: m[3].replace(/\\([()\\])/g, '$1').trim() }),
  )
  function one(filter) {
    const matches = cells.filter(filter)
    if (matches.length !== 1) throw Error('Missing or conflicting bill field')
    return matches[0]
  }
  const at = (x, y) => one((c) => c.x === x && c.y === y).text
  const apn = at(149, 864),
    bill = at(147, 725)
  if (
    !/^\d{3}-\d{3}-\d{3}-\d$/.test(apn) ||
    apn.replace(/-/g, '').slice(0, 9) !== id ||
    !/^\d{4}-\d+$/.test(bill) ||
    !bill.startsWith(year + '-') ||
    at(40, 725).split(' ')[0] !== apn ||
    [480, 224].some((y, i) => at(40, y) !== at(40, 725) || at(147, y) !== bill + ' ' + (2 - i))
  )
    throw invalidSourceRecord;
  const money = (s) => {
    if (!/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(s)) throw Error('Invalid bill amount')
    return Number(s.slice(1).replace(/,/g, ''))
  }
  const row = (label) => one((c) => clean(c.text) === label).y
  function amount(label) {
    const y = row(label)
    return money(one((c) => c.y === y && c.x > 500 && c.text.startsWith('$')).text)
  }
  const land = amount('LAND'),
    improvements = amount('IMPROVEMENTS'),
    personal = amount('PERSONAL PROP')
  const gross = amount('GROSS VALUE'),
    exempt = amount('EXEMPTIONS'),
    net = amount('NET VALUE AS OF JAN 1, ' + year)
  const ad = 'TOTAL AD VALOREM TAXES'
  const rate = at(484, row(ad))
  const adTotal = amount(ad),
    special = amount('ADD: SPECIAL TAXES & ASSESSMENTS')
  const specialRow = row('TOTAL SPECIAL TAXES & ASSESSMENTS')
  const specialTotal = money(one((c) => c.y === specialRow && c.x > 150 && c.x < 300).text)
  if (
    land + improvements + personal !== gross ||
    gross - exempt !== net ||
    !/^\d+\.\d{4}$/.test(rate) ||
    special !== specialTotal
  )
    throw Error('Tax bill totals disagree')
  // Use the levy before payment credits or late charges. Check both tables.
  const cents = (v) => Math.round(100 * v)
  for (const [left, right, lower, total] of [
    [200, 300, specialRow, special],
    [500, 600, row(ad), adTotal],
  ]) {
    const amounts = cells.filter(
      (c) => c.x > left && c.x < right && c.y > lower && c.y < 710 && c.text.startsWith('$'),
    )
    // Ad valorem lines round individually. The printed total is split
    // between two coupons, so allow a further cent of rounding there.
    const sum = amounts.reduce((s, c) => s + cents(money(c.text)), 0)
    const allowance = left === 500 ? Math.ceil(amounts.length / 2) + 1 : 0
    if (left === 500) {
      const rates = amounts.map((c) => at(484, c.y))
      if (
        rates.some((v) => !/^\d+\.\d{4}$/.test(v)) ||
        rates.reduce((s, v) => s + Number(v.replace('.', '')), 0) !==
          Number(rate.replace('.', '')) ||
        Math.abs(cents(adTotal) - net * Number(rate)) > 2
      )
        throw Error('Inconsistent levy rate')
    }
    if (Math.abs(sum - cents(total)) > allowance)
      throw Error('Assessment line items do not reconcile')
  }
  const tax = {
    tax_year: year,
    period_start_date: year + '-07-01',
    period_end_date: period[2] + '-06-30',
    property_land_amount: land,
    property_building_amount: improvements,
    property_assessed_value_amount: gross,
    property_exemption_amount: exempt,
    property_taxable_value_amount: net,
    county_taxable_value_amount: net,
    millage_rate: Number(rate.replace('.', '')) / 1000,
    yearly_tax_amount: (cents(adTotal) + cents(special)) / 100,
    monthly_tax_amount: null,
  }
  return { bill, tax, site: billAddress(at(88, 898)) }
}

function billAddress(line) {
  const parts = /^([1-9]\d*(?:-\d+| [13]\/[24]|[A-Z])?) (.+?), ([A-Z '-]+) CA(?: (\d{5})(?:-(\d{4}))?)?$/.exec(clean(line))
  if (!parts) throw Error('Missing property address')
  const street =
    /^(.+?) (AVE|ST|RD|LN|DR|CT|CIR|BLVD|PL|WAY|TER|TRL|PKWY|PLZ|HWY|SQ|LOOP|PATH|WALK|CTRS|CV|CMN|RUN|PT|VIS|XING)(?: (?:#|APT |UNIT |STE )?([A-Z0-9-]+))?$/.exec(
      parts[2],
    )
  if (!street || /\b(?:AVE|ST|RD|LN|DR|CT|WAY) (?:APT|UNIT|STE|SUITE)$/.test(street[1]))
    throw invalidSourceRecord;
  return address(parts[1], street[1], street[2], street[3] || '', parts[3], parts[4], parts[5])
}
const url = 'https://taxcolp.cccttc.us/PTS_TaxbillsPdfCY'
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const source = 'bill'
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== source) throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  if (request.url !== url || request.method !== 'GET') throw Error('Unexpected source')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function entity(name, value, parent = 'property', relation = 'property_has_' + name) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property') await link(relation, parent, name)
  }
  async function property(value, site, location) {
    if (
      (input.parcel_id != null && input.parcel_id !== value.parcel_identifier) ||
      (input.parcel != null && input.parcel.parcel_identifier !== value.parcel_identifier)
    )
      throw invalidSourceRecord;
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[source],
    )
    await entity('property', value)
    await entity('normalized_address', site, 'property', 'property_has_address')
    await entity('location', {
      block: null,
      section: null,
      township: null,
      range: null,
      ...location,
    })
  }
  const id = q.APN?.[0]
  if (
    Object.keys(q).length !== 1 ||
    q.APN?.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{9}$/.test(id)
  )
    throw invalidSourceRecord;
  const { bill, tax, site } = readBill(await readCaptureBytes(source), id)
  await property(
    { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null },
    site,
    {},
  )
  await entity('tax', tax)
  await entity('file', {
    original_url: url + '?APN=' + id,
    name: 'Contra Costa secured property tax bill ' + bill,
    file_format: 'pdf',
  })
  await link('tax_has_file', 'tax', 'file')
  await entity('tax_authority', {
    authority_name: 'Contra Costa County Treasurer-Tax Collector',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  if (tax.property_exemption_amount > 0)
    await entity(
      'tax_exemption',
      { tax_year: tax.tax_year, exemption_value: tax.property_exemption_amount },
      'tax',
      'tax_has_exemptions',
    )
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
