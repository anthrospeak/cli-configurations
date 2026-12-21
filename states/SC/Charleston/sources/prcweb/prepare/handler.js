const valid = (id) =>
  typeof id === 'string' && /^(?!0{10})\d{10}[AB]?$/.test(id)
function check(ok, message) {
  if (!ok) throw Error(message)
}
const norm = (x) =>
  (x ?? '').trim().toUpperCase().replaceAll('.', '').replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  CRST: 'Crst',
  CREST: 'Crst',
  CV: 'Cv',
  COVE: 'Cv',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  LOOP: 'Loop',
  PASS: 'Pass',
  PATH: 'Path',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  PT: 'Pt',
  POINT: 'Pt',
  RD: 'Rd',
  ROAD: 'Rd',
  RUN: 'Run',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  TRL: 'Trl',
  WAY: 'Way',
  WALK: 'Walk',
  LANDING: 'Lndg',
  LNDG: 'Lndg',
  TRCE: 'Trce',
  TRACE: 'Trce',
  SQ: 'Sq',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const invalid =
  /\b(?:VACANT|NO SITE|NAME UNKNOWN|PARCEL|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT SET|NO ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|PENDING|NOT APPLICABLE|NA|N A|UNK|UNDEFINED|MULTIPLE|VARIOUS|MISSING|REDACTED|TEST|UNAVAILABLE|UNADDRESSED|X+)\b/
const direction = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
function site(raw, city = null, zip = null) {
  const line = norm(raw)
  const unit = line.match(
    /,? (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    post = direction(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()],
    pre = words.length > 1 && direction(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5,}/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !invalid.test(line) &&
      !/(?:\b(?:LOT|TRACT|BOX|UNIT|APT|SUITE|STE|BLDG|BUILDING|TRLR|ADDRESS)\b| \d+ )/.test(
        name,
      ) &&
      !/^0+$/.test(unit?.[1]) &&
      !words.some((v, i) => suffix[v] && /^\d/.test(words[i + 1])),
    'Unnumbered, incomplete or ambiguous property street',
  )
  if (city !== null || zip !== null)
    check(
      /^[A-Z][A-Z '-]+$/.test(city) &&
        !invalid.test(city) &&
        /^294\d\d$/.test(zip),
      'Invalid site locality',
    )
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Charleston',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

function selector(input, params) {
  check(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      valid(input.parcel_id) &&
      !Object.keys(params ?? {}).length,
    'Only Charleston parcel_id is supported',
  )
  return input.parcel_id
}

// Charleston County Auditor historical property record cards. The current owner
// and January 1 columns are snapshots, not labeled grantors and grantees.
const home = 'https://prcweb.charlestoncounty.org/Home/'
const lookup = 'SearchByParcelID',
  detail = 'ViewParcelData',
  scope = 'SearchSalesResult'
function redirect(html) {
  const matches = [
    ...html.matchAll(/href="\/Home\/ViewParcelData\?parcelId=([A-Za-z0-9]+)"/g),
  ]
  check(matches.length === 1, 'Expected a parcel card redirect')
  return matches[0][1]
}
const text = (s) => s.replace(/\s+/g, ' ').trim()
function table($, id, columns) {
  const t = $('table[id="' + id + '"]')
  const fields = t
    .find('thead th')
    .toArray()
    .map((h) => text($(h).text()))
  check(
    t.length === 1 && fields.join('|') === columns,
    'Unexpected Auditor table',
  )
  return t
    .find('tbody tr')
    .toArray()
    .map((tr) => {
      const row = $(tr)
        .children('td')
        .toArray()
        .map((td) => text($(td).text()))
      check(row.length === fields.length, 'Truncated Auditor row')
      return row
    })
}
function money(s) {
  if (!s || s === '-') return null
  check(/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(s), 'Invalid price')
  const n = Number(s.slice(1).replaceAll(',', ''))
  check(
    Number.isFinite(n) && n < Number.MAX_SAFE_INTEGER,
    'Invalid consideration',
  )
  return n
}
function date(s) {
  const iso = s.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  check(
    /^\d{4}-\d\d-\d\d$/.test(iso) &&
      iso >= '1700-01-01' &&
      !['1899-12-30', '1899-12-31', '1900-01-01'].includes(iso) &&
      Date.parse(iso) <= Date.now() &&
      new Date(iso).toISOString().slice(0, 10) === iso,
    'Invalid transfer date',
  )
  return iso
}
function card($, id) {
  const summary = table($, 'table', 'Parcel ID|Sub-Division|Tax District')
  check(
    valid(id) && summary.length === 1 && summary[0][0] === id,
    'Wrong or ambiguous Charleston TMS',
  )
  function label(k) {
    const l = $('label').filter((_, x) => text($(x).text()) === k)
    check(l.length === 1, 'Missing or conflicting ' + k)
    return l
  }
  const field = (k) => text(label(k).parent().next('div').text())
  const address = site(field('Property Address'))
  const legal = field('Legal Description'),
    sub = summary[0][1]
  const total = text(label('Total:').parent().text()).replace(/^Total: */, '')
  check(/^(?:\d+(?:\.\d+)?|)$/.test(total), 'Invalid acreage')
  const sales = [],
    seen = new Set()
  for (const row of table(
    $,
    'myTable',
    'Current Owner - 1|Current Owner - 2|Owner 1 as of Jan 1|Owner 2 as of Jan 1|Deed|Deed Date|Sale Date|Sale Price',
  )) {
    const [ref, deedDate, saleDate, amount] = row.slice(4)
    const deed = /^([A-Z0-9]+)-(\d+)$/.exec(ref)
    check(deed && !seen.has(ref), 'Invalid or repeated deed reference')
    seen.add(ref)
    const iso = date(saleDate)
    check(/^\d\d\/\d\d\/\d{4}$/.test(saleDate), 'Unexpected sale date format')
    sales.push({
      ref,
      book: deed[1],
      page: deed[2],
      deedDate: deedDate && deedDate !== '-' ? date(deedDate) : null,
      iso,
      saleDate,
      price: money(amount),
    })
  }
  sales.sort((a, b) => b.iso.localeCompare(a.iso))
  check(
    new Set(sales.map((x) => x.iso)).size === sales.length,
    'Ambiguous same-day transfers',
  )
  return { address, legal, sub, acres: Number(total), sales }
}
// Verify the scope of this exact historical deed within the same Auditor
// sale register. Never populate a situs or transfer from another parcel.
function allocation($, id, row) {
  const all = table(
    $,
    'myTable',
    'Deed|Deed Date|Street Name|Street #|Sale Date|Sale Price|Sub Division|Parcel Id (TMS)',
  )
  check(
    all.length &&
      all.every((x) => x[4] === row.iso) &&
      !/results limited|first \d+ results|too many results/i.test(
        $('body').text(),
      ),
    'Incomplete Auditor sale day',
  )
  const same = all.filter((x) => x[0] === row.ref)
  const hit = same.filter((x) => x[7] === id)
  // A deed may repeat once per historical street and parcel. Require
  // agreement across every occurrence for this TMS and suppress shared prices.
  check(
    hit.length > 0 &&
      hit.every(
        (x) =>
          money(x[5]) === row.price && (!row.deedDate || row.deedDate === x[1]),
      ),
    'Missing or conflicting deed in sale register',
  )
  return same.length === 1
}
async function record(id, target, get, load) {
  check(/^[a-zA-Z0-9]+$/.test(target), 'Invalid card reference')
  const $ = load(await get('card', detail, { parcelId: [target] }))
  const data = card($, id)
  for (const kind of ['Owner', 'Plat']) {
    const links = $('a[href^="/Home/' + kind + 'Commets?"]')
    check(
      links.length === 1 &&
        links.attr('href') === '/Home/' + kind + 'Commets?parcelId=' + target,
      'Conflicting card links',
    )
  }
  for (const [i, row] of data.sales.entries()) {
    if (
      row.price === null ||
      row.iso < '1991-01-01' ||
      /\b(?:LOTS|LTS|TRACTS|PARCELS|MULTIPLE|BULK|GROUP SALE|COMBINED|MULTI|PORTION|SPLIT)\b|[&+]/i.test(
        data.legal,
      )
    )
      continue
    row.check = 'scope' + i
    const day = await get(row.check, scope, {
      FromDate: [row.saleDate],
      ToDate: [row.saleDate],
    })
    row.allocated = allocation(load(day), id, row)
  }
  return data
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  // The public search returns a 302 navigation, not a record. Capture the
  // full 200 card and verify both the public reference and the printed TMS.
  const search = await tools.http.request({
    url: home + lookup,
    method: 'GET',
    multiValueQueryString: { ParcelID: [id] },
  })
  check(search.status === 302, 'Auditor lookup HTTP ' + search.status)
  const target = redirect(search.text())
  check(
    search.headers.location === '/Home/ViewParcelData?parcelId=' + target,
    'Conflicting card redirect',
  )
  await record(
    id,
    target,
    async (name, path, multiValueQueryString) => {
      const r = await tools.http.request({
        url: home + path,
        method: 'GET',
        multiValueQueryString,
      })
      check(r.status === 200, 'Auditor ' + path + ' HTTP ' + r.status)
      const body = r.text()
      check(
        !/sessionid|captcha|access denied|__viewstate|verificationtoken|access_token/i.test(
          body,
        ),
        'Unexpected response',
      )

      await tools.capture.save(name === 'card' ? 'card' + id : name, r)
      return body
    },
    tools.cheerio.load,
  )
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
