const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw Error('Ambiguous property address or unit')
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const base = 'https://tpti.hamiltontn.gov/AppFolder/'
const pattern = /^(\d{3}[A-Z]?) ([A-Z]?) (\d{3}(?:\.\d{2})?)$/
const decode = (s) =>
  s
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/<[^>]+>/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
function field(html, key) {
  const found = [
    ...html.matchAll(
      new RegExp('<span id="ctl00_MainContent_lbl' + key + '"[^>]*>([\\s\\S]*?)</span>', 'g'),
    ),
  ]
  if (found.length !== 1) throw Error('Missing or duplicate Trustee ' + key)
  return decode(found[0][1])
}
function rows(html) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
    [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]),
  )
}
function summary(html, pmuid, id) {
  const grid = field(html, 'StateGrid'),
    address = site(field(html, 'PropAddress'))
  if (grid !== clean(id) || !html.includes('action="./Trustee_PropertyInfo.aspx?pmuid=' + pmuid + '"'))
    throw Error('Conflicting Trustee property')
  const bills = []
  for (const cells of rows(html)) {
    const m = /href='Trustee_TaxBill.aspx\?pmuid=(\d+)&tbuid=(\d+)'/.exec(cells[0] || '')
    if (!m) continue
    const [, year, label, , type, use] = cells.map(decode)
    const pickup = label?.endsWith(' P')
    const number = pickup ? label.slice(0, -2) : label
    const tag = pickup ? year + 'p' + number : year
    if (
      cells.length !== 9 ||
      m[1] !== pmuid ||
      !/^\d{4}$/.test(year) ||
      +year < 1900 ||
      +year > new Date().getUTCFullYear() + 1 ||
      !/^\d+$/.test(number) ||
      type !== 'Real Property' ||
      bills.some((b) => b.tag === tag || b.uid === m[2] || (b.year === year && b.number === number))
    )
      throw Error('Ambiguous Trustee bill index')
    bills.push({ year, tag, pickup, number, use, uid: m[2] })
  }
  if (!bills.length || bills.length !== (html.match(/Trustee_TaxBill.aspx\?/g) || []).length)
    throw Error('Incomplete tax bill history')
  return { bills, grid, address }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id,
    m = typeof id === 'string' && pattern.exec(id)
  if (!m || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id in State Grid format')
  async function get(path, q) {
    const r = await tools.http.request({
      url: base + path + '.aspx',
      method: 'GET',
      multiValueQueryString: q,
    })
    if (r.status !== 200 || /captcha|access_token|sessionid|password|verificationtoken/i.test(r.text()))
      throw Error('Trustee response unavailable ' + r.status)
    return r
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 950))
  const page = await get('Trustee_PropertySearch', { SearchType: ['0'] })
  const fields = Object.fromEntries(
    [...page.text().matchAll(/<input type="hidden" name="(__[A-Z]+)"[^>]*?value="([^"]*)"/g)].map((x) => [
      x[1],
      x[2],
    ]),
  )
  if (!fields.__VIEWSTATE || !fields.__EVENTVALIDATION) throw Error('Missing Trustee form')
  for (const [key, value] of Object.entries({
    txtMap: m[1],
    txtGroup: m[2],
    txtParcel: m[3],
    cmdMGP_Search: 'Search',
  }))
    fields['ctl00$MainContent$' + key] = value
  await pause()
  const response = await tools.http.request({
    url: base + 'Trustee_PropertySearch.aspx',
    method: 'POST',
    multiValueQueryString: { SearchType: ['0'] },
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  const pmuid =
    /^(?:(?:https:\/\/tpti\.hamiltontn\.gov)?\/AppFolder\/|\.\/)?Trustee_PropertyInfo\.aspx\?pmuid=(\d+)$/.exec(
      response.headers.location || '',
    )?.[1]
  if (response.status !== 302 || !pmuid) throw Error('No unique Trustee parcel redirect ' + response.status)
  await pause()
  const index = await get('Trustee_PropertyInfo', { pmuid: [pmuid] })
  const { bills } = summary(index.text(), pmuid, id)
  await tools.capture.save('index', index)
  for (const b of bills) {
    await pause()
    const bill = await get('Trustee_TaxBill', { pmuid: [pmuid], tbuid: [b.uid] })
    if (
      field(bill.text(), 'StateGrid') !== clean(id) ||
      field(bill.text(), 'BillYear') !== b.year ||
      field(bill.text(), 'BillNum') !== b.number
    )
      throw Error('Conflicting annual tax bill')
    await tools.capture.save('bill' + b.tag, bill)
  }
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
