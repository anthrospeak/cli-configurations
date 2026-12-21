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
  const pre = dir(words[0]) && words.length > 1 ? words.shift() : null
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
  // A one-word street may be published without a suffix. Leave it absent.
  const end = words.length > 1 ? words.pop() : null,
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (end !== null && !suffix) ||
    !/[A-Z]{2}/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNK|UNKNOWN|VACANT|DUMMY|TEST|WITHHELD|MISSING|ADDRESS|UNNAMED|VARIOUS|UNDEVELOPED|PARCEL|LAND|LOT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Madison',
    country_code: 'US',
    route_number: null,
  }
}
// Madison County Treasurer. The tax-list result links the annual pages by a separate account number.
const url = 'https://treasurer-madison.datapitstop.us/cgi.exe'
const plain = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&#39;', "'")
      .replaceAll('&quot;', '"'),
  )
function check(ok, reason) {
  if (!ok) throw Error(reason)
}
function request(query) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, [String(v)]])),
  }
}
function recordId(id) {
  check(
    typeof id === 'string' && /^48-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id),
    'Expected a Madison state parcel number',
  )
  return id
}
function site(raw) {
  const parts = raw.split(/<BR\s*\/?>/i).map((x) => plain(x).toUpperCase())
  check(
    parts.length === 2 || (parts.length === 3 && /^(?:APT |STE |UNIT |SUITE |# ?)[A-Z\d-]+$/.test(parts[1])),
    'Ambiguous property address',
  )
  return address(
    parts[0],
    parts.length === 3 ? parts[1] : '',
    parts
      .at(-1)
      .replace(', IN ', ' IN ')
      .replace(/-0000$/, ''),
  )
}
function options(page, year) {
  const list = [...page.matchAll(/<OPTION( SELECTED)? VALUE="(\d{4})">(\d{4}) Payable (\d{4})<\/OPTION>/g)]
  check(
    list.length > 0 &&
      list.length === page.split('<OPTION').length - 1 &&
      list.length <= 50 &&
      list.filter((m) => m[1]).length === 1 &&
      list.every((m) => m[2] === m[3] && +m[3] + 1 === +m[4] && !!m[1] === (m[2] === year) && +m[2] >= 1900),
    'Conflicting year selector',
  )
  const years = list.map((m) => m[2])
  check(new Set(years).size === years.length, 'Duplicate tax year')
  return years
}
function identify(page, id) {
  const rows = [
    ...page.matchAll(
      /<TR VALIGN="TOP">\s*<TD[^>]*>([^<>]*)<\/TD>\s*<TD NOWRAP><A HREF="([^"]+)">([^<>]+)<BR>\s*([^<>]+)<\/A><\/TD>\s*<TD>[\s\S]*?<\/TD>\s*<TD>([\s\S]*?)<\/TD>\s*<\/TR>/g,
    ),
  ]
  check(
    /Showing Items: 1 thru 1 of Search Total : 1 Maximum:/.test(plain(page)) &&
      rows.length === 1 &&
      page.split('CALL_PROGRAM=C009INFO').length === 2,
    'Expected one tax parcel',
  )
  const [, district, href, key, map, raw] = rows[0]
  const ref = /^\?CALL_PROGRAM=C009INFO&FINDINFO=(\d{11})&TAXYEAR=(\d{4})&ORIGIN=A$/.exec(
    href.slice(url.length),
  )
  check(
    href.startsWith(url) && ref && key === id && id.endsWith('-' + district) && /^[A-Z0-9.-]+$/i.test(map),
    'Conflicting parcel or detail link',
  )
  return {
    id,
    district,
    map,
    account: ref[1],
    current: ref[2],
    site: site(raw),
    years: options(page, ref[2]),
  }
}
function rows(page) {
  return [...page.matchAll(/<TR\b[^>]*>((?:(?!<TR\b)[\s\S])*?)<\/TR>/gi)].map((r) =>
    [...r[1].matchAll(/<TD\b[^>]*>([\s\S]*?)<\/TD>/gi)].map((c) => c[1]),
  )
}
function readSite(page, ctx, y) {
  const table = rows(page)
  const field = (k) => {
    const matches = table.filter((row) => plain(row[0] || '') === k)
    check(matches.length === 1 && matches[0].length === 2, 'Missing or duplicate ' + k)
    return matches[0][1]
  }
  check(
    page.includes('NAME="FINDINFO" VALUE="' + ctx.account + '"') &&
      options(page, y).join() === ctx.years.join() &&
      plain(table[2][0]) === y + ' Payable ' + (+y + 1) &&
      plain(field('Parcel #:')).split(' ')[0] === ctx.id &&
      plain(field('Map #:')) === ctx.map &&
      plain(field('Tax District:')).startsWith(ctx.district + ': ') &&
      JSON.stringify(site(field('Property Address:'))) === JSON.stringify(ctx.site),
    'Conflicting parcel, year or address in ' + y,
  )
  return table.map((row) => row.map(plain))
}
async function records(id, get) {
  async function read(key, query) {
    const page = await get(key, request(query))
    check(
      page.includes('Madison County Government, Indiana') &&
        page.includes('County Treasurer') &&
        page.trim().endsWith('</HTML>') &&
        !/sessionid|cookie|token|password|captcha|viewstate/i.test(page),
      'Unexpected Treasurer response',
    )
    return page
  }
  const ctx = identify(
    await read('search', { PAGEID: '0003', CALL_PROGRAM: 'C009LIST', FIND_TAXID: recordId(id) }),
    id,
  )
  const details = []
  for (const y of [ctx.current, ...ctx.years.filter((y) => y !== ctx.current)]) {
    const query = { CALL_PROGRAM: 'C009INFO', FINDINFO: ctx.account, TAXYEAR: y, ORIGIN: 'A' }
    const page = await read('year' + y, query)
    const table = readSite(page, ctx, y)
    details.push({
      y,
      page,
      table,
      href:
        url +
        '?' +
        Object.entries(query)
          .map(([k, v]) => k + '=' + v)
          .join('&'),
    })
  }
  return { ...ctx, details }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const names = new Set()
  const id = captures.find((c) => c.name === 'search')?.request.multiValueQueryString?.FIND_TAXID?.[0]
  const ctx = await records(id, async (name, spec) => {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString,
      expected = spec.multiValueQueryString
    check(
      !names.has(name) &&
        req?.url === url &&
        req.method === 'GET' &&
        req.body == null &&
        q &&
        Object.keys(q).length === Object.keys(expected).length &&
        Object.keys(q).every((k) => JSON.stringify(q[k]) === JSON.stringify(expected[k])),
      'Unexpected Treasurer request',
    )
    names.add(name)
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return readCaptureBytes(name).toString()
  })
  check(names.size === captures.length, 'Unexpected captures')
  const { current, details } = ctx
  const { page, table } = details[0]
  const evidence = (kind, key, y) => link(kind + '_has_source_http_request', key, 'source_http_request_' + y)
  async function add(kind, data, key = kind, y = current) {
    await writeJson(key, data)
    await evidence(kind, key, 'year' + y)
    return key
  }
  function field(k) {
    const matches = table.filter((row) => row[0] === k)
    check(matches.length === 1 && matches[0].length === 2, 'Conflicting ' + k)
    return matches[0][1]
  }
  const code =
    /^Real Estate Property Information Residential (51[0-3]): Residential One Family Dwelling\b/i.exec(
      table[1][0],
    )
  check(code, 'Unsupported property class')
  const loc = /^([\d.]+) Township: (\d{1,2}[NS]) Range: (\d{1,2}[WE]) Section: (\d{1,2})$/.exec(
    field('Acres:'),
  )
  check(loc && Number.isFinite(+loc[1]), 'Unexpected survey')
  const legalAt = table.findIndex((r) => r[0] === 'Legal Description:')
  check(legalAt >= 0, 'Missing legal description')
  const legal = table[legalAt + 1]
  check(
    legal?.length === 1 &&
      legal[0] &&
      !/\b(?:UNIT|BLDG|APT|SUITE|CONDO)\b|#/i.test(legal[0]) &&
      !ctx.site.unit_identifier,
    'Missing legal description or ambiguous unit',
  )
  const plat = /^(.+?) (?:L|LOT) (\d+[A-Z]?)$/i.exec(legal[0])
  const prop = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal[0],
  }
  if (plat) prop.subdivision = plat[1].replace(/ PL \d+$/, '')
  await add('property', prop)
  await add('normalized_address', ctx.site)
  await evidence('normalized_address', 'normalized_address', 'search')
  await evidence('property', 'property', 'search')
  await link('property_has_address', 'property', 'normalized_address')
  await add('location', {
    township: loc[2],
    range: loc[3],
    section: loc[4],
    lot: plat?.[2] || null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  for (const { y, href } of details) {
    const file = await add(
      'file',
      { name: 'Madison County Treasurer, real estate, tax year ' + y, original_url: href },
      'file_' + y,
      y,
    )
    await link('property_has_file', 'property', file)
  }
  await add('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (+loc[1] > 0) {
    await add('lot', {
      lot_size_acre: +loc[1],
      lot_type: +loc[1] > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
  // Use the Treasurer's tax-year column and final Taxes, never a balance, installment or gross tax.
  function number(s) {
    check(/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s), 'Invalid numeric cell: ' + s)
    return Number(s.replaceAll(',', ''))
  }
  const history = (t) => t.filter((r) => /^\d{4} Pay \d{4}$/.test(r[0]))
  const billed = history(table)
  check(
    billed.length > 0 &&
      new Set(billed.map((r) => r[0])).size === billed.length &&
      billed.every(
        (r) =>
          r.length === 7 && ctx.years.includes(r[0].slice(0, 4)) && +r[0].slice(-4) === +r[0].slice(0, 4) + 1,
      ),
    'Incomplete tax history',
  )
  for (const { y, table: t, page: raw } of details) {
    check(JSON.stringify(history(t)) === JSON.stringify(billed), 'Different historical taxes')
    const calc = t.findIndex((r) => r[0] === 'Tax Calculations for: ' + y + ' Payable ' + (+y + 1))
    const net = t.findIndex((r) => r[0] === '= Taxable Assessment')
    check(calc > 0 && net > calc && t[net + 1][0] === 'Gross Tax', 'Incomplete assessment ' + y)
    const components = t.slice(calc + 2, net)
    const land = [],
      improvements = [],
      items = []
    for (const row of components) {
      check(row.length === 2, 'Unrecognized tax component')
      if (row[0] === '- Deductions/Exemptions' && row[1] === '0') continue
      const amount = number(row[0])
      if (/^Cap \d .*Land$/.test(row[1])) land.push(amount)
      else if (/^Cap \d .*Improvement$/.test(row[1])) improvements.push(amount)
      else {
        check(row[1] && !/^Cap /.test(row[1]), 'Unknown assessment component')
        items.push({ amount, name: row[1] })
      }
    }
    const sum = (a) => a.reduce((x, v) => x + v, 0)
    check(land.length && improvements.length, 'No separate assessed land and building')
    const gross = sum(land) + sum(improvements),
      deductions = sum(items.map((i) => i.amount)),
      taxable = number(t[net][1])
    check(gross === taxable + deductions, 'Conflicting assessment ' + y)
    const assessment = plain(raw.slice(raw.indexOf('Gross Assessment'), raw.indexOf('= Taxable Assessment')))
    const totals = / ([0-9,]+) - Deductions\/Exemptions (?:.* )?([0-9,]+)$/.exec(assessment)
    check(
      totals && number(totals[1]) === gross && number(totals[2]) === deductions,
      'Assessment totals do not reconcile',
    )
    const tax = {
      tax_year: +y,
      property_land_amount: sum(land),
      property_building_amount: sum(improvements),
      property_assessed_value_amount: gross,
      property_exemption_amount: deductions,
      property_taxable_value_amount: taxable,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const bill = billed.find((r) => r[0].startsWith(y + ' Pay '))
    const rate = number(t[net + 1].at(-1).replace(/^Gross Taxes /, ''))
    const start = t.findIndex((r) => r[0] === 'Taxing Unit' && r[1] === 'Rate')
    const end = t.findIndex((r) => r[2] === '100.0000%')
    check(start > 0 && end > start && number(t[end][1]) === rate, 'Conflicting tax rate')
    if (bill) {
      check(number(t[end].at(-1)) === number(bill[6]), 'Conflicting net tax ' + y)
      check(
        number(bill[1]) === gross && number(bill[2]) === deductions && rate > 0 && rate < 1,
        'Inconsistent tax list ' + y,
      )
      tax.yearly_tax_amount = number(bill[6])
      tax.millage_rate = Number((1000 * rate).toFixed(5))
    } else
      check(
        y > current && !rate && t.some((r) => r.includes('Balance:') && r.includes('Not Yet')),
        'Unaccounted tax year ' + y,
      )
    const key = await add('tax', tax, 'tax_' + y, y)
    await link('property_has_tax', 'property', key)
    const district = t.find((r) => r[0] === 'Tax District:')[1]
    const jurisdiction = await add(
      'tax_jurisdiction',
      { jurisdiction_name: district, jurisdiction_type: / (City|Town)$/.test(district) ? 'Municipal' : null },
      'tax_jurisdiction_' + y,
      y,
    )
    await link('tax_has_tax_jurisdiction', key, jurisdiction)
    for (const [j, unit] of t.slice(start + 1, end).entries()) {
      const name = unit[0]
      check(unit.length === 8 && name, 'Invalid taxing unit')
      const category =
        name === 'Madison County'
          ? 'County'
          : / Schools$/.test(name)
            ? 'School District'
            : / Public Library$/.test(name)
              ? 'Library District'
              : / Waste District$/.test(name)
                ? 'Special District'
                : district.endsWith(': ' + name + ' City')
                  ? 'Municipal'
                  : null
      const agency = await add(
        'tax_jurisdiction',
        { jurisdiction_name: name, jurisdiction_type: category },
        'tax_jurisdiction_' + y + '_' + j,
        y,
      )
      await link('tax_has_tax_jurisdiction', key, agency)
    }
    for (const [i, item] of items.entries()) {
      const type = /^Stand Homestead$/i.test(item.name)
        ? 'Homestead'
        : /^Supplemental Hs$/i.test(item.name)
          ? 'Add. Homestead'
          : null
      const ex = await add(
        'tax_exemption',
        { tax_year: +y, exemption_type: type, exemption_value: item.amount },
        'tax_exemption_' + y + '_' + i,
        y,
      )
      await link('tax_jurisdiction_has_tax_exemption', jurisdiction, ex)
    }
  }
  // The transfer ledger can put both deeded parties on separate rows with the same date.
  check(
    table.some((r) => r[0] === 'Transfers'),
    'Missing transfer ledger',
  )
  const indexes = table.map((r, i) => (r[0]?.startsWith('Transfer Date:') ? i : -1)).filter((i) => i >= 0)
  check(indexes.length === page.split('Transfer Date:').length - 1, 'Unparsed transfer')
  const ledger = []
  for (const i of indexes) {
    const [stamp, ref, who, book, last] = table.slice(i, i + 5)
    const date = /^Transfer Date: (\d\d)\/(\d\d)\/(\d{4})\b/.exec(stamp[0])
    check(
      date &&
        ref[1] === 'Tax Id:' &&
        ref[2] === ctx.map &&
        ref[3] === 'Transfer Type:' &&
        who[0] === 'Deeded Owner:' &&
        who[2] === 'Instrument #:' &&
        book[2] === '(Doc#) Book:' &&
        last[0] === 'Page:',
      'Conflicting transfer ledger',
    )
    const iso = date[3] + '-' + date[1] + '-' + date[2]
    check(
      iso > '1900-01-01' && +date[3] <= +current + 1 && new Date(iso).toISOString().slice(0, 10) === iso,
      'Invalid transfer date',
    )
    ledger.push({
      date: iso,
      kind: ref[4],
      owner: who[1],
      instrument_number: who[3],
      book: book[3],
      page: last[1],
    })
  }
  // Only companies and banks with explicit designations are unambiguous in these undelimited names.
  function company(name) {
    return name && /\b(?:Llc|Inc|Corp|Ltd|Lp|Bank Usa)\.?$/i.test(name) && !/[;&]/.test(name)
  }
  check(table[3][0] === 'Deeded Owner:', 'Unknown ownership block')
  const active = /^\(\d\d\/\d\d\/\d{4}\) (.+?)(?= \(\d\d\/|$)/.exec(table[3][1])?.[1]
  const kinds = {
    Warranty: 'Warranty Deed',
    Warrenty: 'Warranty Deed',
    'Corporate Warranty': 'Warranty Deed',
    'Special Warranty': 'Special Warranty Deed',
    'Limited Warranty Deed': 'Special Warranty Deed',
    'Quit Claim Deed': 'Quitclaim Deed',
    "Sheriff's Deed": "Sheriff's Deed",
  }
  ledger.sort((a, b) => b.date.localeCompare(a.date))
  for (const [i, row] of ledger.entries()) {
    const sale = await add('sales_history', { ownership_transfer_date: row.date }, 'sales_history_' + i)
    await link('property_has_sales_history', 'property', sale)
    const deed = {}
    if (Object.hasOwn(kinds, row.kind)) deed.deed_type = kinds[row.kind]
    for (const field of ['instrument_number', 'book', 'page']) {
      const value = row[field]
      if (!value || /^0+$/.test(value)) continue
      check(/^[A-Z0-9.-]+$/i.test(value), 'Invalid deed reference')
      deed[field] = value
    }
    if (Object.keys(deed).length) {
      const doc = await add('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', sale, doc)
      await link('deed_has_file', doc, 'file_' + current)
    }
    if (company(row.owner)) {
      const party = await add('company', { name: row.owner, sunbiz_document_number: null }, 'company_' + i)
      await link('sales_history_has_company', sale, party)
      if (i === 0 && active === row.owner) await link('company_has_property', party, 'property')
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
