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
    county_name: 'Johnson',
    country_code: 'US',
    route_number: null,
  }
}
// Johnson County Treasurer, Low Tax Info. A duplicate is a tax account returned by the parcel search.
const api = 'https://lowtaxinfo.com/lti-api/LowMobileTaxData.svc/api/'
function search(id) {
  if (typeof id !== 'string' || !/^41\d{16}$/.test(id)) throw invalidSourceRecord;
  return {
    url: api + 'PropertySearch',
    method: 'GET',
    multiValueQueryString: { CorpCode: ['JOH'], parcel: [id], page_number: ['0'] },
  }
}
function details(dup, year) {
  return {
    url: api + 'GetParcel',
    method: 'GET',
    multiValueQueryString: { CorpCode: ['JOH'], dup: [dup], PayYear: [String(year)] },
  }
}
function county(data) {
  const p = data?.systemParameters?.[0]
  if (
    data?.systemParameters?.length !== 1 ||
    p.CORPCODE !== 'JOH' ||
    p.COUNTYNAME !== 'JOHNSON' ||
    p.COUNTYNUMBER !== 41 ||
    !Number.isSafeInteger(p.PayYear) ||
    p.PayYear < 2000 ||
    p.PayYear > 2100
  )
    throw Error('Expected Johnson County pay year')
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
    !/^41-\d\d-\d\d-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(key) ||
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
// Compare historic spelling without rewriting the current reported street.
function sameSite(left, right) {
  const expand = (site) => {
    const directions = { N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' }
    if (!Object.hasOwn(directions, site.street_pre_directional_text)) return site
    return {
      ...site,
      street_name: directions[site.street_pre_directional_text] + ' ' + site.street_name,
      street_pre_directional_text: null,
    }
  }
  return equivalent(expand(left), expand(right))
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
    // Old accounts used a local PIN. Both StateKey forms and the notice still identify the parcel.
    (p.PIN !== ctx.key && !(y < 2022 && /^\d{13}$/.test(p.PIN) && d.taxSummary.length === 1)) ||
    p.UNFORMATEDSTATEKEY !== ctx.id ||
    !sameSite(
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
  // The property street can omit the condominium unit. Only a labeled unit on
  // the same parcel's legal description can supply it. Never use the lot/building.
  const condo = /^RESIDENTIAL CONDOMINIUM UNIT /i.test(clean(p.CLASSDESCRIPTION))
  const legalUnit = /\bUNIT ([A-Z0-9-]+)\b/.exec(upper(p.LEGALDESCRIPTION))?.[1]
  if (
    condo !== Boolean(legalUnit) ||
    (legalUnit &&
      (!/^[A-Z0-9]*[1-9][A-Z0-9-]*$/.test(legalUnit) ||
        (ctx.site.unit_identifier && ctx.site.unit_identifier !== legalUnit)))
  )
    throw invalidSourceRecord;
  const resolved = { ...ctx.site, unit_identifier: legalUnit || ctx.site.unit_identifier }
  if (ctx.resolved && !equivalent(ctx.resolved, resolved)) throw Error('Conflicting legal unit')
  ctx.resolved = resolved
  for (const s of d.taxSummary) {
    const noticeUnit = /\bUNIT ([A-Z0-9-]+)\b/.exec(upper(s.LegalDescription))?.[1]
    if (noticeUnit && noticeUnit !== resolved.unit_identifier) throw Error('Conflicting notice unit')
    if (
      s.DuplicateNumber !== ctx.dup ||
      s.StateParcelNumber !== ctx.key ||
      s.TaxIDNumber !== ctx.key ||
      s.TaxType !== 'R' ||
      !sameSite(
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
  // Search shows the latest working year. Include intervening annual assessments.
  const last = Math.max(...years)
  if (last > ctx.year + 2) throw invalidSourceRecord;
  for (let y = ctx.year + 1; y < last; y++) if (!years.includes(y)) years.push(y)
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
  const vacant = upper(p.CLASSDESCRIPTION) === 'RESIDENTIAL VACANT PLATTED LOT'
  if (
    !vacant &&
    !/^RESIDENTIAL CONDOMINIUM UNIT FAMILY DWELLING ON A PLATTED LOT$/i.test(clean(p.CLASSDESCRIPTION)) &&
    !/^RESIDENTIAL ONE FAMILY DWELLING (?:ON A PLATTED LOT|ON UNPLATTED LAND)/i.test(
      clean(p.CLASSDESCRIPTION),
    )
  )
    throw invalidSourceRecord;
  const noticeLegal = current.taxSummary[0]?.LegalDescription
  const legal = clean(
    noticeLegal && clean(noticeLegal.replaceAll('\x1e', '')) === clean(p.LEGALDESCRIPTION)
      ? noticeLegal.replaceAll('\x1e', ' ')
      : p.LEGALDESCRIPTION,
  )
  const plat = /^(.+?)(?: SEC [0-9A-Z]+)?(?: PT)? LOT ([A-Z0-9-]+)\b/i.exec(legal)
  const lot = clean(p.PROPERTYLOTNUMBER)
  if (plat && lot && lot !== plat[2]) throw invalidSourceRecord;
  const block = /\bB ([A-Z0-9]+)$/i.exec(legal)?.[1]
  const property = {
    parcel_identifier: id,
    property_type: vacant
      ? 'LandParcel'
      : /^RESIDENTIAL CONDOMINIUM /i.test(p.CLASSDESCRIPTION)
        ? 'Condominium'
        : 'SingleFamily',
    property_usage_type: 'Residential',
    ...(vacant ? { build_status: 'VacantLand' } : {}),
    property_legal_description_text: legal || null,
  }
  if (plat) property.subdivision = plat[1]
  await add('property', property)
  await add('normalized_address', ctx.resolved)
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
        name: 'Johnson County Treasurer, Low Tax Info, pay year ' + y,
        original_url: api + 'GetParcel?CorpCode=JOH&dup=' + ctx.dup + '&PayYear=' + y,
      },
      key,
      y,
    )
    await link('property_has_file', 'property', key)
  }
  await file(ctx.year)
  await add('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(p.PROPERTYACRES) && p.PROPERTYACRES > 0) {
    await add('lot', {
      lot_size_acre: p.PROPERTYACRES,
      lot_type: p.PROPERTYACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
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
    if (p.MAILINGADDRESS2 && !/^(?:SUITE|UNIT|APT|STE) [A-Z0-9-]+$/.test(upper(p.MAILINGADDRESS2))) return
    if (!p.MAILINGADDRESS1 || !p.MAILINGCITY || !p.MAILINGSTATE || !p.MAILINGZIPCODE) return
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
    if (
      place.state_code === 'IN' &&
      / (?:STREET|DRIVE|ROAD|LANE|AVE|ST|DR|LN|RD|CT|WAY|PL|CIR|AVE|PKWY)$/.test(line)
    ) {
      const a = address(line, upper(p.MAILINGADDRESS2), city + ' IN ' + place.postal_code)
      delete a.county_name
      return { ...a, ...place }
    }
    if (p.MAILINGADDRESS2) return
    const m =
      /^([1-9]\d*) ([A-Z]+(?: [A-Z]+)*) (PKWAY|PKWY|AVE|DR|RD|BLVD|ST)(?: (NE|SE|NW|SW))? STE ([A-Z0-9-]+)$/.exec(
        line,
      )
    if (!m) return
    const suffix = { PKWAY: 'Pkwy', PKWY: 'Pkwy', AVE: 'Ave', DR: 'Dr', RD: 'Rd', BLVD: 'Blvd', ST: 'St' }
    const ext = ctx.rows.find((a) => a.PayYear === ctx.year)
    if (
      upper(ext.MailingAddress1) === line &&
      upper(ext.MailingCity) === city &&
      ext.MailingState === place.state_code &&
      ext.MailingZipCode === place.postal_code &&
      /^\d{4}$/.test(ext.MailingZipPlus4) &&
      ext.MailingZipPlus4 !== '0000'
    ) {
      if (place.plus_four_postal_code && place.plus_four_postal_code !== ext.MailingZipPlus4)
        throw Error('Conflicting mail extension')
      place.plus_four_postal_code = ext.MailingZipPlus4
    }
    return {
      ...place,
      street_number: m[1],
      street_pre_directional_text: null,
      street_name: m[2],
      street_suffix_type: suffix[m[3]],
      street_post_directional_text: m[4] || null,
      unit_identifier: m[5],
      route_number: null,
    }
  }
  const mail = owners.length ? mailing() : null
  if (mail) {
    await add('normalized_address', mail, 'normalized_address_mailing')
    await link(
      'normalized_address_has_source_http_request',
      'normalized_address_mailing',
      'source_http_request_search',
    )
  }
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
    let items = d.exemptionsDeductions
    if (items.some((r) => r.PAYYEAR !== y || String(r.PROPERTYID) !== ctx.dup || !amount(r.AMOUNT)))
      throw invalidSourceRecord;
    // An adjusted assessment supersedes the original deductions for that year.
    const adj = d.adjustments
    if (adj?.TotalAV) {
      if (
        adj.GrossLandValue !== land ||
        adj.GrossImprovementValue !== building ||
        adj.TotalAV !== gross ||
        !amount(adj.NetAV)
      )
        throw invalidSourceRecord;
      items = adj.AdjustmentExemptionDeductions.map((r) => {
        if (
          r.PayYear !== y ||
          r.PropertyMasterUID !== d.propertyInfo.PROPERTYMASTERUID ||
          r.TaxType !== 'R' ||
          !amount(r.Amount)
        )
          throw invalidSourceRecord;
        return { DESCRIPTION: r.Name, AMOUNT: r.Amount }
      })
      if (
        items.reduce((v, r) => v + r.AMOUNT, 0) !== adj.ExemptDeduct ||
        adj.ExemptDeduct + adj.NetAV !== gross
      )
        throw invalidSourceRecord;
    }
    const deductions = items.reduce((a, r) => a + r.AMOUNT, 0)
    const net = gross - deductions
    if (net < 0) throw Error('Excess deductions')
    // The Low Tax Info real-property display labels Tax Year / Pay Year as PAYYEAR-1 / PAYYEAR.
    // Keep the annual evidence keyed by pay year, including the forward working assessments.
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
      const change = rows[0]?.Adjustments ?? 0
      const adjusted = cents(bill) + cents(change)
      if (
        rows.length !== 1 ||
        !amount(bill) ||
        !Number.isFinite(change) ||
        adjusted < 0 ||
        (change && (check == null || cents(rows[0].Balance) !== adjusted)) ||
        (check != null && adjusted !== cents(check))
      )
        throw invalidSourceRecord;
      total += adjusted
    }
    const history = current.taxHistory.find((r) => r.PayYear === String(y))
    const other = d.otherAssessments.reduce((a, r) => a + cents(r.TotalBilling), 0)
    if (
      history &&
      history.TotalTax !== null &&
      (cents(history.TotalTax) !== total + other + cents(history.Delinquencies) ||
        cents(history.TotalTax) !==
          cents(history.SpringTax) + cents(history.FallTax) + cents(history.Delinquencies))
    )
      throw Error('Bill does not reconcile in ' + y)
    // Zero-dollar forward estimates are not finalized bills.
    if (y > ctx.year && total) throw invalidSourceRecord;
    if (y <= ctx.year && total > 0) tax.yearly_tax_amount = total / 100
    if (y > ctx.year && !items.length) {
      // Working assessments with no populated deduction table are not a final net value.
      delete tax.property_taxable_value_amount
      delete tax.property_exemption_amount
    }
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
        jurisdiction_type: /^(?:Town|City) Of | (?:Town|City)$/i.test(district) ? 'Municipal' : null,
      },
      'tax_jurisdiction_' + y,
      y,
    )
    await link('tax_has_tax_jurisdiction', key, jurisdiction)
    for (const [i, r] of items.entries()) {
      const type =
        r.DESCRIPTION === 'HOMESTEAD CREDIT'
          ? 'Homestead'
          : r.DESCRIPTION === 'HOMESTEAD - SUPP'
            ? 'Add. Homestead'
            : r.DESCRIPTION === 'VET TOTAL DISAB'
              ? 'Wid/Vet/Dis'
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
    // Some older Indiana midnight values serialize at 01:00 with a daylight offset.
    if (
      !/T0[01]:00:00\.000Z$/.test(date) ||
      date.slice(0, 4) > String(ctx.year) ||
      date.startsWith('1900-01-01') ||
      date.startsWith('1899-12-30')
    )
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
      if (!clean(value) || /^0+$/.test(clean(value))) continue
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
