const modes = ['profileall', 'value_history', 'tax_bills_int']
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]{0,5}$/.test(id)
function address(value, unit = '') {
  const line = upper(value)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]+?) (RD|ST|AV|AVE|BLVD|LN|CT|HWY|WAY|TRL|CIR|DR|PT|TER|PL|PKWY|LOOP|XING|PATH|RUN|CV|EXT|TRCE|ALY|BND|RIDGE|RDG|SQ|WALK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const extra = upper(unit).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    !m ||
    /^99999/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:PO BOX|P O BOX|UNKNOWN|NONE|NULL|NA|UNNAMED|UNASSIGNED|UNAVAILABLE|TBD|TBA|UNK|N A|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|MULTIPLE|MISSING|UNDEFINED|REDACTED|PENDING|VACANT|VARIOUS|UNDETERMINED|TEST|INVALID)\b/.test(
      line + ' ' + extra,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|BLDG|LOT|OR|AND|\d+)\b/.test(m[3]) ||
    (m[6] && extra && m[6] !== extra) ||
    (clean(unit) && !extra) ||
    ((extra || m[6]) && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra || m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: m[3],
    street_pre_directional_text: m[2] || null,
    street_post_directional_text: m[5] || null,
    street_suffix_type: { AV: 'Ave', RIDGE: 'Rdg' }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: extra || m[6] || null,
    city_name: null,
    county_name: 'Rowan',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
const url = 'https://tax.rowancountync.gov/Datalets/Datalet.aspx'
const query = (id, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [id] })
function field($, table, label) {
  const rows = $('table[id="' + table + '"] tr')
    .toArray()
    .filter((r) => clean($(r).children('td').first().text()) === label)
  if (rows.length > 1) throw invalidSourceRecord;
  return rows.length ? clean($(rows[0]).children('td').eq(1).text()) : ''
}
function verify($, id, mode) {
  const line = clean($('h1 td.DataletHeaderBottom[align=right]').text())
  if (
    !valid(id) ||
    !/Rowan County/i.test($('title').text()) ||
    clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + id ||
    $('h1 td.DataletHeaderBottom[align=right]').length !== 1 ||
    (mode === 'profileall' &&
      (field($, 'Parcel', 'Parcel ID:') !== id || field($, 'Parcel', 'Prop Address:') !== line))
  )
    throw invalidSourceRecord;
  address(line)
  return line
}
import * as cheerio from 'cheerio'
function grid($, column, optional = false) {
  const rows = $('tr')
    .toArray()
    .filter(
      (r) =>
        clean($(r).children('td').first().text()) === column.split('|')[0] &&
        clean($(r).children('td').eq(1).text()) === column.split('|')[1],
    )
  if (!rows.length && optional) return []
  const tables = rows.map((r) =>
    $(r)
      .parent()
      .children('tr')
      .toArray()
      .map((x) =>
        $(x)
          .children('td')
          .toArray()
          .map((c) => clean($(c).text())),
      )
      .filter((a) => a.some(Boolean)),
  )
  if (
    !tables.length ||
    tables[0][0].join('|') !== column ||
    tables.some((t) => JSON.stringify(t) !== JSON.stringify(tables[0])) ||
    tables[0].some((a) => a.length !== tables[0][0].length)
  )
    throw Error('Missing or conflicting table ' + column)
  return tables[0].slice(1)
}
function amount(raw) {
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\.\d+$/.test(raw)) throw Error('Invalid number ' + raw)
  return Number(raw.replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  if (docs.length !== modes.length) throw Error('Unexpected capture count')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value, name = type, sources = ['profileall']) {
    await writeJson(name, value)
    for (const s of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + s.replace(/-/g, '_'))
    return name
  }
  const pages = {}
  let id, line
  for (const mode of modes) {
    const key = mode.replace(/_/g, '-'),
      req = docs.find((a) => a.name === key)?.request,
      q = req?.multiValueQueryString
    id ??= q?.pin?.[0]
    const expected = query(id, mode)
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(q).length !== 3 ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
    const $ = cheerio.load(await readCapture(key))
    const current = verify($, id, mode)
    if (line && current !== line) throw Error('Mismatched address')
    line = current
    pages[mode] = $
    const src = 'source_http_request_' + mode
    await writeJson(src, req)
    await link('source_http_request_has_source_document', src, input.capture_documents[key])
    await put(
      'file',
      {
        name: 'Rowan County ' + id + ' ' + mode,
        original_url: url + '?mode=' + mode + '&UseSearch=no&pin=' + encodeURIComponent(id),
      },
      'file_' + mode,
      [key],
    )
  }
  const $ = pages.profileall,
    parcel = (k) => field($, 'Parcel', k)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: parcel('Legal Desc:') || null,
    zoning: parcel('Zoning:') || null,
  }
  const use = { R: 'Residential', C: 'Commercial', I: 'Industrial' }[parcel('TR Class').split('-')[0]]
  if (use) property.property_usage_type = use
  const cards = grid($, 'Card:|Type:|Description|Built:|Eff Yr:|Grade|SF Area:|Value:', true).filter(
    (a) => ['RES', 'COM'].includes(a[1]),
  )
  if (cards.length) {
    property.property_type = 'Building'
    if (cards.length === 1) {
      const [, , description, year, effective] = cards[0]
      if (+year >= 1600 && +year < 2100) property.property_structure_built_year = +year
      if (+effective >= 1600 && +effective < 2100) property.property_effective_built_year = +effective
      if (/SINGLE FAMILY DWELLING/.test(description)) property.number_of_units = 1
    }
  }
  if (/IMPROVED/.test(parcel('Land Use/Strat:'))) property.build_status = 'Improved'
  if (/VACANT/.test(parcel('Land Use/Strat:')) && !cards.length) property.build_status = 'VacantLand'
  await put('property', property)
  await put('normalized_address', address(line))
  await link('property_has_address', 'property', 'normalized_address')
  for (const d of docs) await link('property_has_file', 'property', 'file_' + d.name.replace(/-/g, '_'))
  const legal = property.property_legal_description_text || ''
  const lotNo = /\b(?:LOT |L(?=\d))([A-Z0-9-]+)\b/.exec(legal)?.[1],
    block = /\bBLK ([A-Z0-9-]+)\b/.exec(legal)?.[1]
  {
    await put('location', {
      lot: lotNo || null,
      block: block || null,
      township: null,
      range: null,
      section: null,
    })
    await link('property_has_location', 'property', 'location')
  }
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const land = grid(
    $,
    'Line:|LT:|Land Code:|Notes:|Units:|Acres:|Sq Ft:|Base Rate|Adj Rate:|Adj % 1:|Adj %2:|Land Value',
    true,
  )
  const total = land.find((r) => r[0] === 'Total:')
  if (total && (amount(total[5]) > 0 || amount(total[6]) > 0)) {
    const acres = amount(total[5])
    await put('lot', {
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_size_acre: acres || null,
      lot_area_sqft: amount(total[6]) || null,
      lot_type: acres
        ? acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
        : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const names = []
  let inNames = false
  $('table[id="Owner Mailing"] tr').each((_, row) => {
    const cells = $(row).children('td'),
      k = clean(cells.eq(0).text())
    if (k) inNames = k === 'Owner'
    if (inNames) names.push(clean(cells.eq(1).text()))
  })
  for (const row of grid($, 'Own #|Owner Name', true)) names.push(row[1])
  await owners(names, put, link)
  const sales = grid($, 'Date|Book|Page|Instrument|Sale Price|Validity Code|Grantee', true)
  // Dated field notes identify aggregate deed stamps. They do not allocate
  // prices. Withhold the earlier history through the latest such annotation.
  const multi = $('table[id="Field Notes"] tr')
    .toArray()
    .flatMap((r) => {
      const cells = $(r).children('td')
      if (
        !/\b(?:MULTI[- ]?PARCEL|MULTIPLE (?:TRACTS|PARCELS)|STAMPS FOR (?:[2-9]|\d{2,}) (?:PAR|TR))/i.test(
          clean(cells.eq(1).text()),
        )
      )
        return []
      const m = /^\d\d\/\d\d\/(\d\d)\b/.exec(clean(cells.last().text()))
      return [m ? (Number(m[1]) < 70 ? 2000 : 1900) + Number(m[1]) : Infinity]
    })
  const seen = new Set()
  let n = 0,
    previous
  for (const row of sales) {
    const [day, book, page, instrument, price, code, grantee] = row
    if (/^(SPL|PT) - /.test(instrument)) continue // parcel splits, including parent tract not sold
    const d = /^(\d\d)-([A-Z]{3})-(\d{4})$/.exec(day)
    if (!d || +d[3] < 1901 || +d[3] >= 2100) throw Error('Missing or placeholder transfer date')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(d[2]) + 1
    const iso = d[3] + '-' + String(month).padStart(2, '0') + '-' + d[1]
    if (
      !new Date(iso).toISOString().startsWith(iso) ||
      seen.has(iso + ' ' + book + '/' + page) ||
      (previous && previous < iso)
    )
      throw invalidSourceRecord;
    seen.add(iso + ' ' + book + '/' + page)
    previous = iso
    const sale = { ownership_transfer_date: iso }
    // X transactions can report aggregate stamps. Only accept routine parcel sales.
    if (
      price &&
      amount(price) > 0 &&
      ['', '$', 'D', 'V', 'G', 'P', 'O'].includes(code) &&
      /^(WD|SPWD|SALE|LE|SPEC) - /.test(instrument) &&
      !multi.some((y) => +d[3] <= y)
    )
      sale.purchase_price_amount = amount(price)
    const key = await put('sales_history', sale, 'sales_history_' + n)
    await link('property_has_sales_history', 'property', key)
    {
      const deed_type = {
        WD: 'Warranty Deed',
        SPWD: 'Special Warranty Deed',
        LE: 'Life Estate Deed',
        QCD: 'Quitclaim Deed',
        QC: 'Quitclaim Deed',
      }[instrument.split(' ')[0]]
      if (
        /^[1-9]\d*$|^0+[1-9]\d*$/.test(book) &&
        /^\d+$/.test(page) &&
        +page > 0 &&
        !/^WILL /.test(instrument)
      ) {
        const deed = await put('deed', { book, page, ...(deed_type ? { deed_type } : {}) }, 'deed_' + n)
        await link('sales_history_has_deed', key, deed)
        await link('deed_has_file', deed, 'file_profileall')
      }
      await owners([grantee], put, link, key)
    }
    n++
  }
  const values = grid(
    pages.value_history,
    'Tax Year|Appr Land|Deferred Land|Appr Bldg|Assessed Total:|Exempt|SR Exclusion|Vet Exclusion|Taxable Total',
  )
  const bills = grid(
    pages.tax_bills_int,
    'Year|Original Bill|Bill Adjustment|Total Paid|Discount|Interest|Amount Due|July Due|Aug Due',
  )
  const distributions = grid(pages.tax_bills_int, 'Year|RT|Code|Authority|Auth Name|Rate|Amount', true)
  const years = new Map()
  for (const [table, rows] of [
    ['values', values],
    ['bills', bills],
  ])
    for (const row of rows) {
      const year = row[0]
      if (year === 'Total:') continue
      if (!/^(?:19|20)\d\d$/.test(year)) throw invalidSourceRecord;
      const item = years.get(year) || {}
      if (item[table]) throw Error('Duplicate tax year')
      item[table] = row
      years.set(year, item)
    }
  if (!years.size) throw invalidSourceRecord;
  for (const [year, record] of years) {
    const sources = []
    const tax = {
      tax_year: +year,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (record.values) {
      const [, land, deferred, bldg, assessed, exempt, sr, vet, taxable] = record.values
      Object.assign(tax, {
        property_land_amount: amount(land),
        property_building_amount: amount(bldg),
        property_assessed_value_amount: amount(assessed),
        property_taxable_value_amount: amount(taxable),
        property_market_value_amount: amount(land) + amount(bldg),
      })
      if (exempt || sr || vet)
        tax.property_exemption_amount = [exempt, sr, vet].reduce((a, b) => a + (b ? amount(b) : 0), 0)
      sources.push('value-history')
    }
    const rates = distributions.filter((r) => r[0] === year && r[1] === 'RE' && r[2] === 'TAX')
    if (record.bills) {
      tax.yearly_tax_amount = Math.round((amount(record.bills[1]) + amount(record.bills[2])) * 100) / 100
      if (rates.length && rates.every((r) => r[5]))
        tax.millage_rate = Math.round(rates.reduce((a, b) => a + amount(b[5]), 0) * 1e9) / 1e6
      sources.push('tax-bills-int')
    }
    const key = await put('tax', tax, 'tax_' + year, sources)
    await link('property_has_tax', 'property', key)
  }
}
async function owners(names, put, link, sale = null) {
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  let i = 0
  for (const name of new Set(
    names.map((v) => upper(v).replace(/ (?:& (?:HUS|WF)(?: ET AL)?|ET AL)$/, '')),
  )) {
    if (
      !name ||
      /\b(?:SEE|COMMENTS|UNKNOWN|UNASSIGNED|NULL|NONE|ESTATE|ESATE|LIFE|TRUSTEE|TRUST|HEIRS|ADDITIONAL|NAMES|ET AL|ETAL|ETUX|AND|COUNTY|CITY|CHURCH|TOWN|BANK)\b/.test(
        name,
      )
    )
      continue
    if (/\b(?:INC|LLC|LTD|CORP|COMPANY|LLP|LP)\.?$/.test(name)) {
      const key = await put(
        'company',
        { name, sunbiz_document_number: null },
        'company_' + (sale || 'owner') + '_' + ++i,
      )
      if (sale) await link('sales_history_has_company', sale, key)
      else await link('company_has_property', key, 'property')
      continue
    }
    const m =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: (?!JR\.?$|SR\.?$|II$|III$|IV$)([A-Z][A-Z'-]*)\.?)?(?: (JR|SR|II|III|IV)\.?)?$/.exec(
        name,
      )
    if (
      !m ||
      /\b(?:STATE|FAMILY|REALTY|HOMES|DEVELOPMENT|HOLDINGS|GROUP|PROPERTIES|RENTALS|ASSOCIATES|INVESTMENTS)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + (sale || 'owner') + '_' + ++i,
    )
    if (sale) await link('sales_history_has_person', sale, key)
    else await link('person_has_property', key, 'property')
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
