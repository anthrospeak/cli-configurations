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

// Charleston County Auditor historical property record cards. The current owner
// and January 1 columns are snapshots, not labeled grantors and grantees.
const home = 'https://prcweb.charlestoncounty.org/Home/'
const lookup = 'SearchByParcelID',
  detail = 'ViewParcelData',
  scope = 'SearchSalesResult'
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
  // Duplicate street aliases for one TMS do not make a multi-parcel deed.
  return same.length === hit.length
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

function verify(c, url, args) {
  const r = c.request,
    q = r.multiValueQueryString
  check(
    r.method === 'GET' &&
      r.url === url &&
      r.body == null &&
      Object.keys(q).length === Object.keys(args).length &&
      Object.keys(args).every(
        (k) => JSON.stringify(q[k]) === JSON.stringify(args[k]),
      ),
    'Unexpected source request',
  )
}
function writer(ctx) {
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await ctx.writeJson(
      key,
      ctx.input.captures.captures.find((c) => c.name === name).request,
    )
    await link(
      'source_http_request_has_source_document',
      key,
      ctx.input.capture_documents[name],
    )
  }
  async function emit(type, value, name, key = type) {
    await ctx.writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + name,
    )
    return key
  }
  return { link, source, emit }
}

import { load } from 'cheerio'
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures
  const capture = caps.find((c) => /^card\d{10}[AB]?$/.test(c.name)),
    id = capture?.name.slice(4)
  const target = capture?.request.multiValueQueryString.parcelId[0]
  check(valid(id), 'Missing Auditor parcel request')
  const { source, link, emit } = writer(ctx)
  const used = new Set()
  const { sales, legal, sub, address, acres } = await record(
    id,
    target,
    async (name, path, query) => {
      const c = caps.find(
        (x) => x.name === (name === 'card' ? capture.name : name),
      )
      check(c && !used.has(name), 'Missing or duplicate Auditor capture')
      verify(c, home + path, query)
      used.add(name)
      await source(c.name)
      return await ctx.readCapture(c.name)
    },
    load,
  )
  check(used.size === caps.length, 'Unexpected Auditor captures')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal && legal !== '-' ? legal : null,
  }
  if (sub && sub !== '-') property.subdivision = sub
  await emit('property', property, capture.name)

  await link(
    'property_has_address',
    'property',
    await emit('normalized_address', address, capture.name),
  )
  const lot = /\b(?:LT|LOT) +([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null
  const block = /\b(?:BLK|BLOCK) +([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null
  await link(
    'property_has_location',
    'property',
    await emit(
      'location',
      { lot, block, section: null, township: null, range: null },
      capture.name,
    ),
  )
  await link(
    'property_has_file',
    'property',
    await emit(
      'file',
      {
        name: 'Charleston County Auditor historical property card ' + id,
        original_url: home + lookup + '?ParcelID=' + id,
      },
      capture.name,
    ),
  )

  await link(
    'property_has_parcel',
    'property',
    await emit('parcel', { parcel_identifier: id }, capture.name),
  )
  if (acres > 0)
    await link(
      'property_has_lot',
      'property',
      await emit(
        'lot',
        {
          lot_size_acre: acres,
          lot_area_sqft: Math.round(acres * 43560),
          lot_type:
            acres > 0.25
              ? 'GreaterThanOneQuarterAcre'
              : 'LessThanOrEqualToOneQuarterAcre',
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
        },
        capture.name,
      ),
    )

  for (const [i, row] of sales.entries()) {
    const sale = { ownership_transfer_date: row.iso }
    if (row.allocated) sale.purchase_price_amount = row.price
    const key = await emit(
      'sales_history',
      sale,
      capture.name,
      'sales_history_' + i,
    )
    if (row.check)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + row.check,
      )

    await link('property_has_sales_history', 'property', key)
    const deed = await emit(
      'deed',
      { book: row.book, page: row.page },
      capture.name,
      'deed_' + i,
    )
    await link('sales_history_has_deed', key, deed)
    await link('deed_has_file', deed, 'file')
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
