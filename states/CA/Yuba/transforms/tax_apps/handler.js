const endpoint = 'https://apps.mptsweb.com/TaxBillv2/Default.aspx'
function query(id, year, current) {
  return {
    County: ['yuba'],
    Asmt: [id],
    TaxYear: [String(year)],
    RollCat: ['CS'],
    RollYr: [current ? '' : String(year)],
    RollType: ['S'],
  }
}

const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  WAY: 'Way',
  SQUARE: 'Sq',
  RIDGE: 'Rdg',
  CROSSING: 'Xing',
  CREEK: 'Crk',
}
for (const value of Object.values(suffixes)) suffixes[value.toUpperCase()] = value
const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
const placeholder =
  /\b(UNNAMED|UNKNOWN|UNASSIGNED|UNDETERMINED|UNADDRESSED|UNDESIGNATED|TO BE DETERMINED|NO STREET|NOT AVAILABLE|NO SITUS|NO SITE|NOT PROVIDED|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|NONE|NULL|UNK|TBD|VACANT|UNINCORPORATED|ADDRESS PENDING|NA)\b/
function situs(line) {
  if (placeholder.test(line)) throw Error('Placeholder address')
  const street =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |STE |SUITE |UNIT |SPC |SPACE |#) *#?([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (!street || /\b(UNIT|APT|STE|SUITE|SPACE|SPC|PO BOX|P O BOX)\b/.test(street[2]))
    throw invalidSourceRecord;
  if (
    (street[3] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(street[3])) ||
    /^(?:\d+ |P[.]? ?O[.]? BOX )/.test(street[2]) ||
    /\b(?:BLDG|BUILDING|FLOOR|RM|ROOM)\b/.test(street[2])
  )
    throw invalidSourceRecord;
  const words = street[2].replace(/\./g, '').split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes[words.at(-1)]
  if (suffix) words.pop()
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some((w) => direction.test(w)) ||
    !/[A-Z]/.test(words.join(' ')) ||
    (!suffix && !/^(?:STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(words.join(' ')))
  )
    throw Error('Ambiguous street or unmarked unit')
  return {
    street_number: street[1],
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: street[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Yuba',
    state_code: 'CA',
    country_code: 'US',
  }
}

// The public one-page tax PDFs carry named AcroForm text values in UTF-16BE.
// Decode those values, never mailing labels, payment stubs or inferred OCR text.
function fields(bytes) {
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.slice(i, i + 4096))
  // The service appends an empty ASP.NET form after %%EOF. Keep every byte
  // in the source capture and read only the PDF objects here.
  pdf = pdf.slice(0, pdf.lastIndexOf('%%EOF') + 5)
  if (
    !pdf.startsWith('%PDF-') ||
    !/%%EOF\s*$/.test(pdf) ||
    (pdf.match(/\/Type\s*\/Page\b/g) || []).length !== 1
  )
    throw Error('Unexpected secured tax PDF')
  function decode(hex) {
    if (hex.length % 4) throw Error('Invalid UTF-16 field')
    return hex
      .slice(4)
      .replace(/.{4}/g, (s) => String.fromCharCode(parseInt(s, 16)))
      .trim()
  }
  const out = Object.create(null)
  for (const obj of pdf.split('endobj')) {
    const name = /\/T\s*<(FEFF[0-9A-F]+)>/i.exec(obj)
    if (!name) continue
    const value = /\/V\s*<(FEFF[0-9A-F]*)>/i.exec(obj)
    if (!value) continue
    const key = decode(name[1])
    if (Object.hasOwn(out, key)) throw Error('Duplicate bill field ' + key)
    out[key] = decode(value[1])
  }
  return out
}

function amount(raw) {
  if (!/^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw))
    throw Error('Missing or invalid tax amount')
  return Number(raw.replace(/[,$]/g, ''))
}
function parseBill(f, id, year) {
  const apn = id.match(/.../g).join('-')
  if (
    f.ASMT !== apn ||
    f.FEEPARCEL !== apn ||
    f.ORIGINATINGASMT !== apn ||
    f.TAXYEAR !== String(year) ||
    f.FiscalYearFrom !== String(year) ||
    f.FiscalYearThru !== String(year + 1) ||
    f.FORMTITLE1 !== 'YUBA COUNTY ' + year + ' - ' + (year + 1) + ' PROPERTY TAX BILL' ||
    f.FORMTITLE4 !==
      'SECURED TAX ROLL FOR FISCAL YEAR JULY 1, ' + year + ' - JUNE 30, ' + (year + 1) ||
    !/YUBA COUNTY TAX COLLECTOR$/.test(f.FORMTITLE2)
  )
    throw invalidSourceRecord;
  const address = situs(f.ParcelDescription.toUpperCase().replace(/\s+/g, ' '))
  const land = amount(f.BilMarketLandValue)
  const building = amount(f.BilStructuralImprValue)
  const gross =
    land +
    building +
    amount(f.BilFixedImprValue) +
    amount(f.BilGrowingImprValue) +
    amount(f.BilPersonalPropValue) +
    amount(f.BilPersonalPropMHValue)
  const exemptions = []
  for (const i of [1, 2]) {
    const value = amount(f['BilledExemptionAmt' + i])
    if (value > 0) throw Error('Unexpected exemption sign')
    if (value < 0)
      exemptions.push({
        exemption_type: f['ValueDescExempt' + i] === 'HOMEOWNERS EXEMPTION' ? 'Homestead' : null,
        exemption_value: -value,
        tax_year: year,
      })
  }
  const net = amount(f.NETVALUE)
  if (gross - exemptions.reduce((sum, r) => sum + r.exemption_value, 0) !== net)
    throw Error('Taxable value does not reconcile for ' + year)
  const cents = (field) => Math.round(amount(f[field]) * 100)
  const annual =
    cents('GeneralTaxesSum') + cents('AgencyTaxes') + cents('DirectCharges') + cents('FeesDue')
  if (
    annual + cents('PenaltyAmount') !== cents('TOTALTAX') ||
    cents('StubAmt1') + cents('StubAmt2') !== cents('TOTALTAX')
  )
    throw Error('Inconsistent bill totals for ' + year)
  const tax = {
    tax_year: year,
    period_start_date: year + '-07-01',
    period_end_date: year + 1 + '-06-30',
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: gross,
    property_exemption_amount: gross - net,
    property_taxable_value_amount: net,
    yearly_tax_amount: annual / 100,
    monthly_tax_amount: null,
  }
  const rate = /TAX RATE PER \$100\s+(\d+\.\d+)$/.exec(f.CountyTaxes)
  if (!rate && (net || cents('GeneralTaxesSum'))) throw Error('Missing base rate')
  let millionths = rate ? Math.round(Number(rate[1]) * 1e6) : 0
  let agencies = 0
  let charges = 0
  for (let i = 1; i <= 8; i++) {
    if (!f['TAXCODE' + i]) continue
    if (amount(f['ASSESSEDVALUE' + i]) !== net || !/^\d+\.\d{6}$/.test(f['RATE' + i]))
      throw invalidSourceRecord;
    agencies += cents('adTAXAMT' + i)
    millionths += Math.round(Number(f['RATE' + i]) * 1e6)
  }
  for (let i = 9; i <= 17; i++) {
    if (f['TAXAMT' + i]) charges += cents('TAXAMT' + i)
  }
  if (agencies !== cents('AgencyTaxes') || charges !== cents('DirectCharges'))
    throw Error('Agency or direct charges do not reconcile')
  if (rate) tax.millage_rate = millionths / 1e5
  return { address, exemptions, tax }
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const rows = input.captures.captures
  const current = Math.max(...rows.map((c) => Number(c.name.slice(5))))
  const id = rows[0]?.request?.multiValueQueryString?.Asmt?.[0]
  if (
    typeof id !== 'string' ||
    !/^(?!0{12}$)\d{12}$/.test(id) ||
    !Number.isInteger(current) ||
    new Set(rows.map((c) => c.name)).size !== rows.length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  let site
  let linkedExemption = false
  for (const { name, request } of [...rows].sort(
    (a, b) => Number(b.name.slice(5)) - Number(a.name.slice(5)),
  )) {
    const year = Number(name.slice(5))
    const expected = query(id, year, year === current)
    const q = request.multiValueQueryString
    if (
      !/^bill-20\d\d$/.test(name) ||
      year < current - 7 ||
      request.method !== 'GET' ||
      request.url !== endpoint ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw invalidSourceRecord;
    const { address, tax, exemptions } = parseBill(fields(await readCaptureBytes(name)), id, year)
    if (site && JSON.stringify(site) !== JSON.stringify(address))
      throw invalidSourceRecord;
    const source = 'source_http_request_' + year
    await writeJson(source, request)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
    if (!site) {
      site = address
      await writeJson('normalized_address', site)
      await writeJson('property', {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: null,
      })
      await writeJson('location', { township: null, range: null, section: null, block: null })
      await writeJson('tax_authority', {
        authority_name: 'Yuba County Tax Collector',
        authority_category: 'County',
        authority_account_identifier: null,
      })
      await link('property_has_address', 'property', 'normalized_address')
      await link('property_has_location', 'property', 'location')
      await link('property_has_tax_authority', 'property', 'tax_authority')
    }
    for (const key of ['property', 'location', 'normalized_address', 'tax_authority'])
      await link(key + '_has_source_http_request', key, source)
    const bill = 'file_' + year
    const record = 'tax_' + year
    await writeJson(bill, {
      name: 'Yuba County secured property tax bill ' + year,
      original_url:
        endpoint +
        '?' +
        Object.keys(expected)
          .map((k) => k + '=' + expected[k][0])
          .join('&'),
    })
    await link('file_has_source_http_request', bill, source)
    await link('property_has_file', 'property', bill)
    await writeJson(record, tax)
    await link('tax_has_source_http_request', record, source)
    await link('tax_has_file', record, bill)
    // Tax group permits only one authority link and one exemption link across all years.
    if (year === current) await link('tax_has_authority', record, 'tax_authority')
    await link('property_has_tax', 'property', record)
    for (const [i, exemption] of exemptions.entries()) {
      const key = 'tax_exemption_' + year + '_' + i
      await writeJson(key, exemption)
      await link('tax_exemption_has_source_http_request', key, source)
      // Link the most recent applicable exemption. Earlier rows retain their
      // year and provenance through their own tax bill request.
      if (!linkedExemption) {
        await link('tax_has_exemptions', record, key)
        linkedExemption = true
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
