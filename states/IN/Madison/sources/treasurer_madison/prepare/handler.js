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
    throw Error('Missing Madison property address')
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
    throw Error('Ambiguous or placeholder situs')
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
async function acquireParcel({ input, params, tools }) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  await records(input.parcel_id, async (name, spec) => {
    const reply = await tools.http.request(spec)
    check(reply.status === 200, 'Treasurer ' + name + ' HTTP ' + reply.status)
    await tools.capture.save(name, reply)
    return reply.text()
  })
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
