import * as cheerio from 'cheerio'
// Montgomery County, Pennsylvania. Personal noncommercial use only.
// https://propertyrecords.montcopa.org/pt/Forms/HtmlFrame.aspx?mode=content/search/disclaimers/SearchDisclaimer.htm
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, why) {
  if (!ok) throw Error(why)
}
function validate(id) {
  check(
    typeof id === 'string' && /^(?!00|99)\d{12}$/.test(id),
    'Expected a 12-digit Montgomery parcel_id string',
  )
}
function address(line, zip = '') {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 .'-]+?)(?: (?:APT |UNIT |STE |#)([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  check(
    m &&
      !/^9{4,}/.test(m[1]) &&
      !/\b(?:NA|N A|UNK|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|NO NAME|NO STREET|MISSING|UNDEFINED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|ADDRESS|REDACTED|TEST|WITHHELD|BOX|AND|OR|X+)\b/.test(
        line,
      ),
    'Invalid property location',
  )
  const [, number, road, unit] = m,
    words = road.split(' ')
  const dir = (x) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix =
    'Ave St Rd Dr Ct Cir Ln Way Ter Blvd Pl Sq Pike Hwy Pkwy Trl Aly Path Run Row Walk Plz Loop Xing Mews'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1))
  check(suffix, 'Unrecognized street suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|RD|AVE|STREET|DR|LN|CT|\d+)\b/.test(name) &&
      !words.some(dir) &&
      !/^0+$/.test(unit),
    'Ambiguous street or unit',
  )
  check(!zip || /^1[89]\d{3}(?:-\d{4})?$/.test(zip), 'Invalid situs ZIP')
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Montgomery',
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
const modes = ['profileall', 'lot', 'asmt_last', 'assess_hist']
const url = 'https://propertyrecords.montcopa.org/pt/datalets/datalet.aspx'
const query = (id, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [id] })
function table($, name) {
  const t = $('table[id="' + name + '"]')
  check(t.length === 1, 'Missing or ambiguous ' + name)
  return t
}
function fields($, name) {
  const out = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, r) => {
      const k = $(r).children('td.DataletSideHeading'),
        v = $(r).children('td.DataletData'),
        label = clean(k.text())
      if (!label && !clean($(r).text())) return
      check(
        k.length === 1 && v.length === 1 && label && (!(label in out) || label === 'Remarks'),
        'Unexpected ' + name + ' field ' + label,
      )
      out[label] = clean([out[label], v.text()].join(' '))
    })
  return out
}
function verify($, id, mode, profile) {
  validate(id)
  const get = (key) => {
    const node = $('input[id="' + key + '"]')
    check(node.length === 1, 'Missing or duplicate ' + key)
    return node.attr('value')
  }
  const year = get('hdTaxYear')
  check(
    /^20\d\d$/.test(year) &&
      clean($('title').text()) === 'Montgomery, Pennsylvania' &&
      clean($('td.DataletHeaderTop[align=left]').text()) === 'PARID: ' + id,
    'Conflicting Montgomery header',
  )
  for (const [key, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '046',
    hdXJur: '046',
    hdMode: mode.toUpperCase(),
    hdCard: '1',
  }))
    check(get(key) === v, 'Conflicting ' + key)
  const right = $('td.DataletHeaderBottom[align=right]'),
    line = clean(right.text())
  check(
    right.length === 1 &&
      !$('a.NavArrows[title="next page"]').length &&
      !/\b\d+ of \d+\b/.test(clean($('.holder').text())),
    'Ambiguous location or multiple cards',
  )
  const site = address(line)
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    check(
      p.Parid === id.replace(/^(..)(..)(.....)(..)(.)$/, '$1-$2-$3-$4-$5') &&
        p['Property Location'] === line,
      'Conflicting parcel ID or situs',
    )
    check(
      p['Land Use Code'] === '1101' && p['Land Use Description'] === 'R - SINGLE FAMILY',
      'Expected single-family profile',
    )
    return { year, line, p, site }
  }
  check(year === profile.year && line === profile.line, 'Conflicting tax year or property location')
  return profile
}
function integer(s) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s), 'Invalid integer')
  const n = Number(String(s).replace(/,/g, ''))
  check(Number.isSafeInteger(n), 'Out-of-range integer')
  return n
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function add(type, key, data, ...sources) {
    await writeJson(key, data)
    for (const name of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  async function evidence(key, q) {
    const found = caps.filter((c) => c.name === key),
      req = found[0]?.request,
      actual = req?.multiValueQueryString
    check(
      found.length === 1 &&
        req?.url === url &&
        req.method === 'GET' &&
        Object.keys(req).length === 3 &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents?.[key],
      'Unexpected request ' + key,
    )
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const encoded = Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&')
    await add(
      'file',
      'file_' + key,
      { name: 'Montgomery PA ' + id + ' ' + key, original_url: url + '?' + encoded },
      key,
    )
  }
  const id = caps.find((c) => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  validate(id)
  const pages = {}
  let profile
  check(caps.length === modes.length, 'Incomplete or unexpected parcel records')
  for (const mode of modes) {
    const key = mode.replace('_', '')
    await evidence(key, query(id, mode))
    const $ = cheerio.load(await readCapture(key))
    profile = verify($, id, mode, profile)
    pages[key] = $
  }
  const { year, p, site } = profile
  const lot = fields(pages.lot, 'Lot Information')
  check(lot['Lot Size'] === p['Lot Size'] && lot['Lot #'] === p['Lot #'], 'Conflicting lot details')
  const legal = lot.Remarks,
    lotId = lot['Lot #'],
    block = null
  const source = 'profileall',
    propertySources = [source, 'lot']
  function grid($, name, header) {
    const rows = []
    table($, name)
      .find('tr')
      .each((_, row) => {
        const cells = $(row).children('td.DataletData, td.DataletTopHeading')
        if (!cells.length && !clean($(row).text())) return
        check(cells.length === header.split('|').length, 'Invalid ' + name + ' row')
        rows.push(cells.toArray().map((cell) => clean($(cell).text())))
      })
    check(rows.shift()?.join('|') === header && rows.length, 'Missing ' + name + ' records')
    return rows
  }
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Conflicting input identifiers',
  )
  check(
    !/\b(?:CONFIDENTIAL|NOT PROVIDED|ADDRESS UNKNOWN|PROTECTED)\b/.test(site.street_name),
    'Nonpublic or placeholder address',
  )
  check(
    !/\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal) || site.unit_identifier,
    'Missing unit',
  )
  for (const m of legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g))
    check(m[1] === site.unit_identifier, 'Conflicting unit')
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  await add('property', 'property', property, ...propertySources)
  await add('normalized_address', 'normalized_address', site, source)
  await link('property_has_address', 'property', 'normalized_address')
  {
    await add(
      'location',
      'location',
      { block: block || null, lot: lotId || null, township: null, range: null, section: null },
      ...propertySources,
    )
    await link('property_has_location', 'property', 'location')
  }
  // Distinguish the active tax year from dated assessment changes. Tax estimates are not bills.
  const current = grid(
    pages.profileall,
    'Current Assessment',
    'Appraised Value|Assessed Value|Restrict Code',
  )
  check(current.length === 1, 'Multiple current assessments')
  const totals = {}
  for (const [i, key] of ['Appraised', 'Assessed'].entries()) {
    const row = fields(pages.asmtlast, key + ' Value')
    const [land, building, total] = ['Land', 'Building', 'Total'].map((label) =>
      integer(row[key + ' ' + label + ' Value']),
    )
    check(
      land + building === total && total === integer(current[0][i]),
      'Conflicting ' + key + ' amounts',
    )
    totals[key] = { land, building, total }
  }
  const changes = grid(
    pages.assesshist,
    'Assessment History',
    'Appraised Value|Assessed Value|Restrict Code|Effective Date|Reason|Notice Date',
  )
  check(
    integer(changes[0][1]) === totals.Assessed.total,
    'Assessment history conflicts with current roll',
  )
  // Each dated change describes an assessment in its effective year. Do not
  // interpolate intervening years or substitute the notice date for a missing date.
  const dated = []
  for (const [, value, , stamp] of changes) {
    if (!stamp) continue
    const match = /^(\d\d)-([A-Z]{3})-(\d{4})$/.exec(stamp)
    check(match, 'Invalid assessment date')
    const month = 1 + 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(match[2])
    const iso = match[3] + '-' + String(month).padStart(2, '0') + '-' + match[1]
    check(
      +match[3] > 1900 &&
        +match[3] <= +year + 1 &&
        new Date(iso).toISOString().slice(0, 10) === iso &&
        (!dated.length || dated.at(-1).iso > iso),
      'Inconsistent effective date',
    )
    dated.push({ iso, year: +match[3], total: integer(value) })
  }
  check(dated[0]?.total === totals.Assessed.total, 'Cannot date the latest breakdown')
  const effective = dated.find((change) => change.year <= +year)
  check(effective, 'No assessment effective for the tax year')
  // An upcoming appeal can already be displayed in Current Assessment.
  // Attribute the split only to the assessment that it describes.
  const assessments = dated.map((change) => ({ ...change }))
  if (effective.year !== +year) assessments.push({ ...effective, year: +year })
  for (const [i, change] of assessments.entries()) {
    const key = 'tax_' + i
    const tax = {
      tax_year: change.year,
      property_assessed_value_amount: change.total,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const split = change.iso === dated[0].iso && change.year >= +year
    if (split) {
      tax.property_land_amount = totals.Assessed.land
      tax.property_building_amount = totals.Assessed.building
    }
    await add('tax', key, tax, source, 'assesshist', ...(split ? ['asmtlast'] : []))
    await link('property_has_tax', 'property', key)
    for (const k of [source, 'assesshist', ...(split ? ['asmtlast'] : [])])
      await link('tax_has_file', key, 'file_' + k)
  }
  for (const c of caps) await link('property_has_file', 'property', 'file_' + c.name)
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["residential","salehist"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
