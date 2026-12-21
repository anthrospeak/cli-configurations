const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Spartanburg',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const url =
  'https://spartanburgcountytax.qpaybill.com/Taxes/TaxesDetailsType4.aspx'
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  let exemptionLinked = false,
    seq = 0,
    id,
    address,
    source
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  async function emit(type, key, value, ref = source) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, ref)
  }
  const residentialYears = new Set(),
    years = new Set(),
    receipts = new Set()
  for (const { name, request } of input.captures.captures) {
    const q = request.multiValueQueryString
    const receipt = q?.receiptNo?.[0],
      rec = q?.recID?.[0]
    if (
      Object.keys(q || {})
        .sort()
        .join() !== 'recID,receiptNo' ||
      request.url !== url ||
      request.method !== 'GET' ||
      !/^\d+$/.test(receipt) ||
      !/^\d+$/.test(rec) ||
      name !== 'bill-' + receipt ||
      receipts.has(receipt) ||
      q.receiptNo.length !== 1 ||
      q.recID.length !== 1
    )
      throw invalidSourceRecord;
    receipts.add(receipt)
    const html = await readCapture(name)
    if (
      !html.includes(
        'action="./TaxesDetailsType4.aspx?receiptNo=' +
          receipt +
          '&amp;recID=' +
          rec +
          '"',
      )
    )
      throw Error('Wrong public tax detail record')
    function field(k) {
      const tags = [
        ...html.matchAll(
          new RegExp(
            '<span id="ctl00_MainContent_lbl' + k + '"[^>]*>([^<]*)</span>',
            'g',
          ),
        ),
      ]
      if (tags.length > 1) throw Error('Duplicate tax field ' + k)
      return tags[0]?.[1].trim() || ''
    }
    function amount(k) {
      const raw = field(k)
      if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(raw))
        throw Error('Missing or invalid ' + k)
      return Number(raw.replace(/[$,]/g, ''))
    }
    const pin = field('MapNo')
    const year = field('TaxYr')
    if (
      !/^[1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2}$/.test(pin) ||
      field('RecordType') !== 'Real Estate' ||
      !html.includes('Spartanburg County') ||
      field('ReceiptNo') !== receipt ||
      !/^20\d\d$/.test(year) ||
      years.has(year) ||
      [
        id,
        input.captures.request_identifier,
        input.parcel?.parcel_identifier,
      ].some((v) => v != null && v !== pin) ||
      (field('ReceiptAccount') && field('ReceiptAccount') !== receipt) ||
      (field('ReceiptTaxYear') && field('ReceiptTaxYear') !== year)
    )
      throw invalidSourceRecord;
    id = pin
    years.add(year)
    source = 'source_http_request_' + year
    await writeJson(source, request)
    await link(
      'source_http_request_has_source_document',
      source,
      input.capture_documents[name],
    )
    if (years.size === 1) {
      await emit('property', 'property', {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: null,
      })
      await emit('tax_authority', 'tax_authority', {
        authority_name: 'Spartanburg County',
        authority_category: 'County',
        authority_account_identifier: null,
      })
      await link('property_has_tax_authority', 'property', 'tax_authority')
    }
    // Compare the dedicated situs with numbered real estate descriptions, never the taxpayer address.
    const sites = [field('PropAddress'), field('Desc')].filter(
      (x, i) => x && (i === 0 || /^\d/.test(x)),
    )
    if (!sites.length) throw Error('Missing bill situs')
    for (const text of sites) {
      // Empty postal fields print as 00000 0000 on this form.
      const line = text.replace(/ 00000 0000$/, '')
      const a = siteAddress(line)
      if (address && JSON.stringify(a) !== JSON.stringify(address))
        throw invalidSourceRecord;
      if (!address) await writeJson('normalized_address', a)
      address = a
    }
    if (sites.length)
      await link(
        'normalized_address_has_source_http_request',
        'normalized_address',
        source,
      )
    const components = (kind) => {
      const keys = [
        ...html.matchAll(
          new RegExp('id="ctl00_MainContent_lbl(' + kind + '[0-9]+)"', 'g'),
        ),
      ]
        .map((m) => m[1])
        .filter((k) => field(k))
      return keys.length ? keys.reduce((n, k) => n + amount(k), 0) : null
    }
    const land = components('Land'),
      building = components('Building')
    if (
      land !== null &&
      building !== null &&
      Math.abs(land + building - amount('MarketVal')) > 1
    )
      throw invalidSourceRecord;
    const millage = (k) => {
      const raw = field(k).split('/')[1]?.trim()
      if (!raw) return 0
      if (!/^\d+(?:\.\d*)?$/.test(raw)) throw Error('Invalid levy')
      return Number(raw)
    }
    const key = 'tax_' + year,
      file = 'file_' + year
    // Total Taxes can include late collection costs and penalties. Keep the annual bill, including regular fees.
    const net =
      amount('TotalTaxes') -
      (field('Penalty') ? amount('Penalty') : 0) -
      (field('Cost') ? amount('Cost') : 0)
    const charges = ['CountyTax', 'CityTax', 'Fees'].reduce(
      (n, k) => n + amount(k),
      0,
    )
    const credits = ['Residential', 'Homestead', 'Other', 'LocalOpts'].reduce(
      (n, k) => n + amount(k),
      0,
    )
    if (Math.abs(charges - credits - net) > 0.005)
      throw Error('Inconsistent annual taxes for ' + year)
    await emit('tax', key, {
      tax_year: +year,
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: amount('Assmt'),
      property_market_value_amount: amount('MarketVal'),
      yearly_tax_amount: Math.round(net * 100) / 100,
      millage_rate:
        Math.round((millage('District') + millage('City')) * 10000) / 10000 ||
        null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', key)
    if (years.size === 1) await link('tax_has_authority', key, 'tax_authority')
    // The receipt itemizes tax credits, not deductions from the assessed base.
    if (field('Residential') && amount('Residential') > 0) {
      residentialYears.add(year)
      await emit('tax_exemption', 'tax_exemption_residential_' + year, {
        tax_year: +year,
        exemption_value: amount('Residential'),
        exemption_type: null,
      })
    }
    if (field('Homestead') && amount('Homestead') > 0) {
      await emit('tax_exemption', 'tax_exemption_' + year, {
        tax_year: +year,
        exemption_type: 'Homestead',
        exemption_value: amount('Homestead'),
      })
      if (!exemptionLinked)
        await link('tax_has_exemptions', key, 'tax_exemption_' + year)
      exemptionLinked = true
    }
    await emit('file', file, {
      name: 'Spartanburg County real estate tax receipt ' + receipt,
      original_url: url + '?receiptNo=' + receipt + '&recID=' + rec,
    })
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    const notice = html.match(
      /href="([^"]+)" id="ctl00_MainContent_SavePdfLink"/,
    )?.[1]
    if (notice) {
      const ref = notice.match(/^PDF\/(\d+_\d+)\/\1_(\d+)_\d+_(\d{8})\.pdf$/)
      if (
        !ref ||
        ref[2] !== receipt ||
        !html.includes(
          'src="' +
            notice +
            '" id="ctl00_MainContent_PdfBillPresentmentIFrame"',
        )
      )
        throw invalidSourceRecord;
      const noticeFile = 'file_notice_' + year
      await emit('file', noticeFile, {
        name: 'Spartanburg County property tax notice ' + receipt,
        file_format: 'pdf',
        original_url: url.slice(0, url.lastIndexOf('/') + 1) + notice,
      })
      await link('property_has_file', 'property', noticeFile)
      await link('tax_has_file', key, noticeFile)
    }
  }
  if (!exemptionLinked) {
    for (const year of years) {
      if (residentialYears.has(year)) {
        await link(
          'tax_has_exemptions',
          'tax_' + year,
          'tax_exemption_residential_' + year,
        )
        break
      }
    }
  }
  if (!address) throw invalidSourceRecord;
  await emit('location', 'location', {
    latitude: null,
    longitude: null,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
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
