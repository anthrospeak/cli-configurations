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

const host = 'https://assessor.hamiltontn.gov'
const valid = /^\d{3}[A-Z]? [A-Z]? \d{3}(?:\.\d{2})?$/
function card(html, id) {
  const text = clean(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#xA0;|&nbsp;/gi, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#x27;/gi, "'"),
  )
  const fields =
    /CARD 1 OF (\d+) LOCATION (.+?) PROPERTY ACCOUNT NUMBER (\d+) PARCEL ID (.+?) PROPERTY TYPE /.exec(text)
  if (
    !valid.test(id) ||
    !fields ||
    fields[4] !== clean(id) ||
    !html.includes('href="/reports/Sales/' + fields[4] + '/1/0/0/0"')
  )
    throw Error('Missing or conflicting assessment card')
  return {
    address: site(fields[2]),
    street: fields[2],
    account: fields[3],
    count: +fields[1],
    text,
    report: host + '/reports/Sales/' + encodeURIComponent(fields[4]) + '/1/0/0/0',
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params || {}).length ||
    typeof id !== 'string' ||
    !valid.test(id) ||
    Object.keys(input).join() !== 'parcel_id'
  )
    throw Error('Expected parcel_id only')
  async function get(url) {
    const r = await tools.http.request({ url, method: 'GET' })
    if (r.status !== 200 || /sessionid|password|access_token|captcha|verificationtoken/i.test(r.text()))
      throw Error('Assessor response unavailable ' + r.status)
    return r
  }
  const r = await get(host + '/card/' + id.replace(/ +/g, '_'))
  const c = card(r.text(), id)
  await new Promise((resolve) => setTimeout(resolve, 1400))
  const report = await get(c.report)
  if (!report.text().includes('JVBER')) throw Error('Missing assessor sales PDF')
  await tools.capture.save('card', r)
  await tools.capture.save('report', report)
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
