const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw invalidSourceRecord;
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Hancock',
    country_code: 'US',
    route_number: null,
  }
}
// Hancock County Treasurer, Low Tax Info. A duplicate is a tax account returned by the parcel search.
const api = 'https://lowtaxinfo.com/lti-api/LowMobileTaxData.svc/api/'
function search(id) {
  if (typeof id !== 'string' || !/^30\d{16}$/.test(id)) throw invalidSourceRecord;
  return {
    url: api + 'PropertySearch',
    method: 'GET',
    multiValueQueryString: { CorpCode: ['HAN'], parcel: [id], page_number: ['0'] },
  }
}
function details(dup, year) {
  return {
    url: api + 'GetParcel',
    method: 'GET',
    multiValueQueryString: { CorpCode: ['HAN'], dup: [dup], PayYear: [String(year)] },
  }
}
function county(data) {
  const p = data?.systemParameters?.[0]
  if (
    data?.systemParameters?.length !== 1 ||
    p.CORPCODE !== 'HAN' ||
    p.COUNTYNAME !== 'Hancock' ||
    p.COUNTYNUMBER !== 30 ||
    !Number.isSafeInteger(p.PayYear) ||
    p.PayYear < 2000 ||
    p.PayYear > 2100
  )
    throw Error('Expected Hancock County pay year')
  return p.PayYear
}
const upper = (v) => clean(v).toUpperCase()
function siteOf(line, unit, city, state, zip, plus) {
  if (
    !line ||
    !city ||
    state !== 'IN' ||
    !zip ||
    (clean(unit) && !/^(?:APT |STE |UNIT |SUITE |# ?)\w[\w-]*$/.test(upper(unit)))
  )
    throw invalidSourceRecord;
  return address(
    upper(line),
    upper(unit),
    upper(city) + ' IN ' + clean(zip) + (plus && plus !== '0000' ? '-' + plus : ''),
  )
}
const equivalent = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function identify(data, id) {
  const year = county(data)
  const rows = data.Results
  if (
    data.CurrentPage !== 0 ||
    data.MaxPage !== 0 ||
    !Array.isArray(rows) ||
    !rows.length ||
    data.RecordCount !== rows.length ||
    new Set(rows.map((a) => a.PayYear)).size !== rows.length
  )
    throw invalidSourceRecord;
  const current = rows.find((a) => a.PayYear === year)
  const dup = String(current?.DuplicateNumber)
  const key = current?.StateKey
  if (
    !/^\d{1,12}$/.test(dup) ||
    !/^30-\d\d-\d\d-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(key) ||
    key.replace(/[.-]/g, '') !== id
  )
    throw invalidSourceRecord;
  const read = (a) =>
    siteOf(
      a.PropertyAddress1,
      a.PropertyAddress2,
      a.PropertyCity,
      a.PropertyState,
      a.PropertyZipCode,
      a.PropertyZipPlus4,
    )
  const site = read(current)
  for (const a of rows) {
    if (
      a.Status !== 'A' ||
      a.TaxType !== 'R' ||
      a.StateKey !== key ||
      a.UnformattedStateKey !== id ||
      String(a.DuplicateNumber) !== dup ||
      !Number.isInteger(a.PayYear) ||
      !equivalent(site, read(a))
    )
      throw invalidSourceRecord;
  }
  return { year, dup, key, site, id, rows }
}
function verify(d, ctx, y) {
  const p = d.propertyInfo
  if (
    county(d) !== ctx.year ||
    p?.Status !== 'A' ||
    p.RestrictAddress !== false ||
    p.TaxType !== 'Real' ||
    p.PAYYEAR !== y ||
    String(p.PROPERTYID) !== ctx.dup ||
    p.BillingDuplicateNumber !== ctx.dup ||
    p.StateKey !== ctx.key ||
    p.PIN !== ctx.key ||
    p.UNFORMATEDSTATEKEY !== ctx.id ||
    !equivalent(
      ctx.site,
      siteOf(
        p.PROPERTYADDRESS1,
        p.PROPERTYADDRESS2,
        p.PROPERTYCITY,
        p.PROPERTYSTATE,
        p.PROPERTYZIPCODE,
        p.PROPERTYZIPPLUS4,
      ),
    )
  )
    throw invalidSourceRecord;
  for (const s of d.taxSummary) {
    if (
      s.DuplicateNumber !== ctx.dup ||
      s.StateParcelNumber !== ctx.key ||
      s.TaxIDNumber !== ctx.key ||
      s.TaxType !== 'R' ||
      !equivalent(
        ctx.site,
        address(
          upper(s.PropertyAddressLine1),
          s.PropertyAddressLineThree ? upper(s.PropertyAddressLine2) : '',
          upper(s.PropertyAddressLineThree || s.PropertyAddressLine2).replace(', IN ', ' IN '),
        ),
      )
    )
      throw invalidSourceRecord;
  }
}
function priorYears(d, ctx) {
  const years = d.taxHistory.map((r) => Number(r.PayYear))
  if (
    !years.includes(ctx.year) ||
    new Set(years).size !== years.length ||
    years.some((y) => !Number.isInteger(y) || y < 1900 || y > ctx.year)
  )
    throw invalidSourceRecord;
  // Include the separate forward assessment if listed, without treating it as an issued bill.
  for (const row of ctx.rows) {
    if (row.PayYear < 1900 || row.PayYear > 2100) throw invalidSourceRecord;
    if (!years.includes(row.PayYear)) years.push(row.PayYear)
  }
  return years.filter((y) => y !== ctx.year)
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  const read = (key) => JSON.parse(readCaptureBytes(key).toString())
  const used = new Set()
  async function evidence(key, expected) {
    const req = caps.find((c) => c.name === key)?.request,
      q = req?.multiValueQueryString
    if (
      used.has(key) ||
      req?.url !== expected.url ||
      req.method !== 'GET' ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected.multiValueQueryString).length ||
      Object.entries(expected.multiValueQueryString).some(([k, v]) => !equivalent(v, q[k]))
    )
      throw Error('Unexpected parcel evidence ' + key)
    used.add(key)
    const name = 'source_http_request_' + key
    await writeJson(name, req)
    await link('source_http_request_has_source_document', name, input.capture_documents[key])
  }
  const result = read('search')
  const id = result.Results?.[0]?.UnformattedStateKey
  await evidence('search', search(id))
  const ctx = identify(result, id)
  async function annual(y) {
    const name = 'parcel' + y
    await evidence(name, details(ctx.dup, y))
    const data = read(name)
    verify(data, ctx, y)
    return data
  }
  const current = await annual(ctx.year)
  const p = current.propertyInfo
  async function add(type, data, key = type, y = ctx.year) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel' + y)
    return key
  }
  if (
    !/^RESIDENTIAL ONE FAMILY DWELLING (?:ON A PLATTED LOT|ON UNPLATTED LAND)/i.test(
      clean(p.CLASSDESCRIPTION),
    )
  )
    throw invalidSourceRecord;
  const legal = clean(p.LEGALDESCRIPTION)
  const plat = /^(.+?)(?: S\d+)? L(\d+)\b/i.exec(legal)
  const lot = clean(p.PROPERTYLOTNUMBER)
  if (plat && lot && lot !== plat[2]) throw invalidSourceRecord;
  const block = /\bB ([A-Z0-9]+)$/i.exec(legal)?.[1]
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  if (plat && lot) property.subdivision = plat[1]
  await add('property', property)
  await add('normalized_address', ctx.site)
  for (const key of ['property', 'normalized_address'])
    await link(key + '_has_source_http_request', key, 'source_http_request_search')
  await link('property_has_address', 'property', 'normalized_address')
  await add('location', {
    township: clean(p.PROPERTYTOWNSHIP) || null,
    range: clean(p.PROPERTYRANGE) || null,
    section: clean(p.PROPERTYSECTION) || null,
    block: block || null,
    lot: lot || null,
  })
  await link('property_has_location', 'property', 'location')
  const file = async (y) => {
    const key = 'file_' + y
    await add(
      'file',
      {
        name: 'Hancock County Treasurer, Low Tax Info, pay year ' + y,
        original_url: api + 'GetParcel?CorpCode=HAN&dup=' + ctx.dup + '&PayYear=' + y,
      },
      key,
      y,
    )
    await link('property_has_file', 'property', key)
  }
  await file(ctx.year)
  await add('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  // Comma-delimited owner names only. A trust is not a named human or necessarily a company.
  function parties(raw) {
    const name = clean(raw)
    if (/\b(?:LLC|CORP|INC|LTD|LP)\.?$/i.test(name) && !/[;&]/.test(name))
      return [['company', { name, sunbiz_document_number: null }]]
    const m = /^([A-Za-z]+), ([A-Za-z]+(?: [A-Z])?(?: & [A-Za-z]+(?: [A-Z])?)?)$/.exec(name)
    if (!m || /\b(?:TRUST|LLC|ESTATE|UNKNOWN|ET AL|INC|HEIRS|ET UX|NONE|NULL)\b/i.test(name)) return []
    const title = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
    return m[2].split(' & ').map((v) => {
      const [first, middle] = v.split(' ')
      return [
        'person',
        {
          first_name: title(first),
          last_name: title(m[1]),
          middle_name: middle || null,
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ]
    })
  }
  const owners = parties(p.OwnerName)
  // Keep the mailing block separate, with no inferred county.
  function mailing() {
    if (p.MAILINGADDRESS2 || !p.MAILINGADDRESS1 || !p.MAILINGCITY || !p.MAILINGSTATE || !p.MAILINGZIPCODE)
      return
    const line = upper(p.MAILINGADDRESS1),
      city = upper(p.MAILINGCITY)
    if (
      !/^[A-Z][A-Z '-]+$/.test(city) ||
      /UNKNOWN|REDACTED|NO ADDRESS|NONE|TBD/.test(line + ' ' + city) ||
      !/^\d{5}$/.test(p.MAILINGZIPCODE)
    )
      return
    const place = {
      city_name: city,
      state_code: p.MAILINGSTATE,
      postal_code: p.MAILINGZIPCODE,
      plus_four_postal_code: clean(p.MAILINGZIPPLUS4) || null,
      country_code: 'US',
    }
    if (place.state_code === 'IN' && / (?:STREET|DRIVE|ROAD|LANE|AVE|ST|DR|LN|RD|CT|WAY)$/.test(line)) {
      const a = address(line, '', city + ' IN ' + place.postal_code)
      delete a.county_name
      return { ...a, ...place }
    }
    const m = /^([1-9]\d*) (?:([NSEW]) )?([A-Z]+ (?:[A-Z]+|\d+))(?: ([NSEW]))?(?: STE (\w+))?$/.exec(line)
    if (m && ((m[4] && /\d$/.test(m[3])) || (m[5] && !/ (?:ST|DR|AVE|CT|RD|LN|WAY|BLVD|PL|CIR)$/.test(m[3]))))
      return {
        ...place,
        street_number: m[1],
        street_pre_directional_text: m[2] || null,
        street_name: m[3],
        street_suffix_type: null,
        street_post_directional_text: m[4] || null,
        unit_identifier: m[5] || null,
        route_number: null,
      }
  }
  const mail = owners.length ? mailing() : null
  if (mail) await add('normalized_address', mail, 'normalized_address_mailing')
  for (const [i, [kind, obj]] of owners.entries()) {
    const who = await add(kind, obj, kind + '_owner_' + i)
    await link(kind + '_has_property', who, 'property')
    if (mail) await link(kind + '_has_mailing_address', who, 'normalized_address_mailing')
  }
  // The account search and pay-year history cover different years.
  const years = [ctx.year, ...priorYears(current, ctx)]
  for (const y of years) {
    const d = y === ctx.year ? current : await annual(y)
    if (y !== ctx.year) await file(y)
    if (!equivalent(d.transferHistory, current.transferHistory)) throw Error('Different transfer histories')
    if (!equivalent(d.taxHistory, current.taxHistory)) throw Error('Different tax histories')
    const values = d.assessedValues
    const land = values.find((r) => r.Description === 'Land Value')?.Amount
    const building = values.find((r) => r.Description === 'Improvements')?.Amount
    const gross = land + building
    const amount = (n) => Number.isFinite(n) && n >= 0
    if (
      values.length !== 2 ||
      !amount(land) ||
      !amount(building) ||
      values.some(
        (r) =>
          r.PayYear !== y ||
          r.Detail.Total_Land !== land ||
          r.Detail.Total_Improvement !== building ||
          r.Detail.Total !== gross,
      )
    )
      throw invalidSourceRecord;
    const items = d.exemptionsDeductions
    if (items.some((r) => r.PAYYEAR !== y || String(r.PROPERTYID) !== ctx.dup || !amount(r.AMOUNT)))
      throw invalidSourceRecord;
    const deductions = items.reduce((a, r) => a + r.AMOUNT, 0)
    const net = gross - deductions
    if (net < 0) throw Error('Excess deductions')
    // Low Tax Info displays real property as tax year / pay year. Requests use the pay year.
    const taxYear = y - 1
    const tax = {
      tax_year: taxYear,
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: gross,
      property_exemption_amount: deductions,
      property_taxable_value_amount: net,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const cents = (v) => Math.round(v * 100)
    let total = 0
    for (const half of ['Spring', 'Fall']) {
      const rows = d.billingDetail.filter((r) => r.RowCaption === half + ' Tax:')
      const bill = rows[0]?.TaxBill,
        check = d.billingSummary[half.toUpperCase() + '_NETPROPERTYTAX']
      if (y > ctx.year && rows.length === 1 && bill === null && check == null) continue
      if (rows.length !== 1 || !amount(bill) || (check != null && bill !== check))
        throw invalidSourceRecord;
      total += cents(bill)
    }
    const history = current.taxHistory.find((r) => r.PayYear === String(y))
    const other = d.otherAssessments.reduce((a, r) => a + cents(r.TotalBilling), 0)
    if (
      history &&
      history.TotalTax !== null &&
      (cents(history.TotalTax) !== total + other ||
        cents(history.TotalTax) !== cents(history.SpringTax) + cents(history.FallTax))
    )
      throw Error('Bill does not reconcile in ' + y)
    // Zero-dollar forward estimates are not finalized bills.
    if (y > ctx.year && total) throw invalidSourceRecord;
    if (total > 0) tax.yearly_tax_amount = total / 100
    const notice = d.taxSummary[0]
    if (
      notice &&
      new RegExp('\\b' + ctx.year + '\\b').test(notice.InstallmentsDueText) &&
      y <= ctx.year &&
      y >= ctx.year - 1
    ) {
      const prefix = y === ctx.year ? 'SecondYear' : 'FirstYear'
      if (
        notice[prefix + 'TotalGrossAV'] !== gross ||
        notice[prefix + 'TotalNetAV'] !== net ||
        cents(notice[prefix + 'TotalTax']) !== total
      )
        throw Error('Conflicting tax notice in ' + y)
      const rate = notice[prefix + 'LocalTaxRate']
      // Allow a cent of rounding per installment when verifying the percent-to-mills conversion.
      if (total > 0 && amount(rate) && Math.abs((net * rate) / 100 - notice[prefix + 'GrossTax']) <= 0.02)
        tax.millage_rate = Number((10 * rate).toFixed(6))
    }
    const key = await add('tax', tax, 'tax_' + y, y)
    await link('property_has_tax', 'property', key)
    const district = clean(d.propertyInfo.TaxingDistrict)
    if (!district) throw Error('Missing taxing district')
    const jurisdiction = await add(
      'tax_jurisdiction',
      {
        jurisdiction_name: district,
        jurisdiction_type: / (Town|City)$/i.test(district) ? 'Municipal' : null,
      },
      'tax_jurisdiction_' + y,
      y,
    )
    await link('tax_has_tax_jurisdiction', key, jurisdiction)
    for (const [i, r] of items.entries()) {
      const type =
        r.DESCRIPTION === 'Standard Hmst'
          ? 'Homestead'
          : r.DESCRIPTION === 'Supplemental HSC'
            ? 'Add. Homestead'
            : null
      const ex = await add(
        'tax_exemption',
        { tax_year: taxYear, exemption_type: type, exemption_value: r.AMOUNT },
        'tax_exemption_' + y + '_' + i,
        y,
      )
      await link('tax_jurisdiction_has_tax_exemption', jurisdiction, ex)
    }
  }
  const epoch = (r) => Number(/^\/Date\((\d+)/.exec(r.TRANSFERDATE)?.[1])
  const ordered = [...current.transferHistory].sort((a, b) => epoch(b) - epoch(a))
  for (const [i, r] of ordered.entries()) {
    const dt = /^\/Date\((\d+)([-+])(\d\d)(\d\d)\)\/$/.exec(r.TRANSFERDATE)
    if (!dt || String(r.PROPERTYID) !== ctx.dup || !/^-(?:04|05)00$/.test(dt[2] + dt[3] + dt[4]))
      throw Error('Bad transfer')
    const date = new Date(Number(dt[1]) - Number(dt[3]) * 3600000).toISOString()
    if (!date.endsWith('T00:00:00.000Z') || date.slice(0, 4) > String(ctx.year))
      throw invalidSourceRecord;
    const sale = await add(
      'sales_history',
      { ownership_transfer_date: date.slice(0, 10) },
      'sales_history_' + i,
    )
    await link('property_has_sales_history', 'property', sale)
    const deed = {}
    for (const [field, value] of Object.entries({
      instrument_number: r.RECORDERSDOCNBR,
      book: r.RECORDERSBOOK,
      page: r.RECORDERSPAGE,
    })) {
      if (!clean(value)) continue
      if (typeof value !== 'string' || !/^[A-Za-z0-9.-]+$/.test(clean(value)))
        throw Error('Invalid recorder identifier')
      deed[field] = clean(value)
    }
    if (Object.keys(deed).length) {
      const doc = await add('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', sale, doc)
    }
    const prior = parties(r.FROMOWNEROFRECORD)
    const named = parties(/To Deeded Owner:\s*([^\r\n]+)/i.exec(r.NOTE)?.[1])
    for (const [j, [kind, obj]] of [...prior, ...named].entries()) {
      const party = await add(kind, obj, kind + '_transfer_' + i + '_' + j)
      await link('sales_history_has_' + kind, sale, party)
    }
  }
  if (used.size !== caps.length) throw Error('Unexpected captures')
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
