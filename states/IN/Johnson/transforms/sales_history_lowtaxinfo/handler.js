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
  return { year, dup, key, site, id }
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
      s.TaxIDNumber !== p.PIN ||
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
  if (!current.transferHistory.length) throw Error('No reported transfers')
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
    // Sales History permits one direct sale and file link. Every transfer links its source.
    if (i === 0) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file_' + ctx.year)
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
  // The search and current-year detail precede the additional tax years.
  // The mapper verifies the year and selector against the search evidence.
  if (archive.captures[0].name !== 'search' || archive.captures.length < 2)
    return context.reject('MISSING_CURRENT_YEAR')
  const input = { ...context.input, captures: { ...archive, captures: archive.captures.slice(0, 2) } }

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
