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
    throw Error('Missing Johnson property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw Error('Missing unit number')
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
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
    throw Error('Ambiguous or placeholder situs')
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
  if (typeof id !== 'string' || !/^41\d{16}$/.test(id)) throw Error('Expected a compact Johnson state PIN')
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
    throw Error('Incomplete or ambiguous property address')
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
    throw Error('Incomplete or ambiguous parcel search')
  const current = rows.find((a) => a.PayYear === year)
  const dup = String(current?.DuplicateNumber)
  const key = current?.StateKey
  if (
    !/^\d{1,12}$/.test(dup) ||
    !/^41-\d\d-\d\d-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(key) ||
    key.replace(/[.-]/g, '') !== id
  )
    throw Error('Missing active parcel or invalid PIN')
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
      throw Error('Conflicting search rows')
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
    throw Error('Restricted, missing or conflicting tax parcel in ' + y)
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
    throw Error('Ambiguous legal unit')
  const resolved = { ...ctx.site, unit_identifier: legalUnit || ctx.site.unit_identifier }
  if (ctx.resolved && !equivalent(ctx.resolved, resolved)) throw Error('Conflicting legal unit')
  ctx.resolved = resolved
  for (const s of d.taxSummary) {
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
      throw Error('Conflicting tax summary address or parcel')
  }
}
function priorYears(d, ctx) {
  const years = d.taxHistory.map((r) => Number(r.PayYear))
  if (
    !years.includes(ctx.year) ||
    new Set(years).size !== years.length ||
    years.some((y) => !Number.isInteger(y) || y < 1900 || y > ctx.year)
  )
    throw Error('Invalid tax history')
  // Include the separate forward assessment if listed, without treating it as an issued bill.
  for (const row of ctx.rows) {
    if (row.PayYear < 1900 || row.PayYear > 2100) throw Error('Invalid pay year')
    if (!years.includes(row.PayYear)) years.push(row.PayYear)
  }
  // Search shows the latest working year. Include intervening annual assessments.
  const last = Math.max(...years)
  if (last > ctx.year + 2) throw Error('Unexpected forward assessment')
  for (let y = ctx.year + 1; y < last; y++) if (!years.includes(y)) years.push(y)
  return years.filter((y) => y !== ctx.year)
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  async function get(name, request, check) {
    let response = await tools.http.request(request)
    if ([502, 503, 504].includes(response.status)) response = await tools.http.request(request)
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const d = response.json()
    check(d)
    await tools.capture.save(name, response)
    return d
  }
  const result = await get('search', search(id), (d) => identify(d, id))
  const ctx = identify(result, id)
  const annual = (y) => get('parcel' + y, details(ctx.dup, y), (d) => verify(d, ctx, y))
  const current = await annual(ctx.year)
  for (const y of priorYears(current, ctx)) await annual(y)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
