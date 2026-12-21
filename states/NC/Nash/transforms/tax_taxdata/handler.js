const modes = ['profileall', 'valuesall']
const url = 'https://taxdata.nashcountync.gov/datalets/datalet.aspx'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000000|999999)\d{6}$/.test(id)
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const out = Object.create(null)
  table.find('tr').each((_, r) => {
    const label = $(r).children('td.DataletSideHeading'),
      cells = $(r).children('td.DataletData')
    if (!label.length && !cells.length && !clean($(r).text())) return
    const k = clean(label.text())
    if (!k || label.length !== 1 || cells.length !== 1 || k in out)
      throw Error('Ambiguous ' + name + ' field ' + k)
    out[k] = clean(cells.text())
  })
  return out
}
function address(line, city, state, postal, unit) {
  const bad =
    /\b(?:UNASSIGNED|TBD|NO NAME|UNKNOWN|UNNAMED|UNAVAILABLE|NONE|NA|NULL|MISSING|UNDEFINED|TEST|VARIOUS|MULTIPLE|VACANT|NOT ASSIGNED|ADDRESS|REDACTED|UNDETERMINED|NOT AVAILABLE|UNK|X+)\b/i
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 '.-]+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4})?)?$/.exec(postal)
  if (
    !m ||
    /^99999/.test(m[1]) ||
    bad.test(line + ' ' + city + ' ' + unit) ||
    /^0+$/.test(unit) ||
    /^(?:N A|UNAVAILABLE|NOT APPLICABLE|NOT ASSIGNED|NO CITY|N\/A|UNINCORPORATED)$/.test(city) ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?:[A-Z0-9]+(?:-[A-Z0-9]+)?)?$/.test(unit) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|PO BOX|P O BOX|AND|OR)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const tokens = m[2].split(' ')
  const dir = (x) => /^(N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'
      .split(' ')
      .find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    /\b\d+\b/.test(name) ||
    tokens.some(dir) ||
    tokens.some((x) => /^(?:RD|STREET|DR|LN|CT|AVE)$/.test(x))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function situs(p) {
  if (
    !/^\d{12}[A-Z]?$/.test(p.PIN) ||
    !Object.hasOwn(p, 'Unit') ||
    !/^27\d{3}/.test(p['Zip Code']) ||
    !p.City ||
    !p['Physical Address']
  )
    throw invalidSourceRecord;
  return {
    ...address(p['Physical Address'], p.City, 'NC', p['Zip Code'], p.Unit),
    county_name: 'Nash',
  }
}
function verify($, id, mode, year, n) {
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Nash County, NC - Tax Search') ||
    clean($('td.DataletHeaderTop[align=left][colspan="2"]').text()) !== 'PARID: ' + id ||
    /withheld|protected by request|test parcel/i.test($('.holder,td.DataletHeaderBottom').text())
  )
    throw invalidSourceRecord;
  for (const [key, value] of Object.entries({
    hdJur: '064',
    hdTaxYear: year,
    hdMode: mode.toUpperCase(),
    hdPin: id,
    hdXPin: id,
    hdCard: String(n),
  })) {
    const field = $('input[id="' + key + '"]')
    if (field.length !== 1 || field.attr('value') !== value) throw Error('Inconsistent Nash ' + key)
  }
  if (mode === 'profileall') situs(fields($, 'Parcel'))
}
// Follow only the next card link on this parcel's own datalet.
function next($, mode, id, year, n) {
  const anchors = $('a.NavArrows[title="next page"]')
  const counts = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (counts.length > 1 || anchors.length > 1 || (!counts.length && (n > 1 || anchors.length)))
    throw Error('Ambiguous card navigation')
  if (!counts.length) return null
  const [, page, count] = counts[0]
  if (+page !== n || +count < n || +count > 80 || Boolean(anchors.length) !== n < +count)
    throw Error('Incomplete card sequence')
  if (!anchors.length) return null
  const href = anchors.attr('href') || ''
  const m =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=064&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      href,
    )
  if (!m || m[1] !== mode || m[2] !== id || m[3] !== year || +m[4] !== n + 1 || m[5] !== m[7])
    throw invalidSourceRecord;
  return { jur: ['064'], taxyr: [year], card: [m[4]], item: [m[5]], State: [m[6]], items: [m[7]] }
}
function grid($, name, headers) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or repeated ' + name)
  const rows = []
  table.find('tr').each((_, r) => {
    const cells = $(r)
      .children('td')
      .toArray()
      .map((td) => clean($(td).text()))
    if (cells.length === 0 || !cells.some(Boolean)) return
    if (cells.length !== headers.length) throw Error('Unexpected ' + name + ' columns')
    rows.push(cells)
  })
  if (rows.shift()?.join('|') !== headers.join('|')) throw invalidSourceRecord;
  return rows.map((cells) => Object.fromEntries(headers.map((k, i) => [k, cells[i]])))
}
import * as cheerio from 'cheerio'
function money(v) {
  if (!/^\$(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?|\.00)$/.test(v || '')) throw Error('Invalid amount')
  return Number(v.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, ...keys) {
    await writeJson(name, value)
    for (const k of keys) await link(type + '_has_source_http_request', name, 'source_http_request_' + k)
  }
  const captures = input.captures.captures,
    records = {}
  let id,
    year,
    total = 0
  for (const mode of modes) {
    records[mode] = []
    let extra = {},
      expected
    for (let n = 1; extra; n++) {
      const key = mode + (n === 1 ? '' : n)
      const req = captures.find((c) => c.name === key)?.request,
        q = req?.multiValueQueryString
      id ??= q?.pin?.[0]
      const query = { mode: [mode], UseSearch: ['no'], pin: [id], ...extra }
      if (
        req?.url !== url ||
        req.method !== 'GET' ||
        Object.keys(q).length !== Object.keys(query).length ||
        Object.keys(query).some((k) => JSON.stringify(q[k]) !== JSON.stringify(query[k]))
      )
        throw Error('Missing or conflicting request ' + key)
      const $ = cheerio.load(await readCapture(key))
      year ??= $('#hdTaxYear').attr('value')
      verify($, id, mode, year, n)
      extra = next($, mode, id, year, n)
      const count = Number(/\b\d+ of (\d+)\b/.exec(clean($('.holder').text()))?.[1] || 1)
      expected ??= count
      if (count !== expected) throw Error('Changing card count')
      records[mode].push({ key, $ })
      total++
      const source = 'source_http_request_' + key
      await writeJson(source, req)
      const doc = input.capture_documents?.[key]
      if (doc) await link('source_http_request_has_source_document', source, doc)
      const original_url =
        url +
        '?' +
        Object.entries(q)
          .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
          .join('&')
      await entity(
        'file',
        'file_' + key,
        { name: 'Nash County NC ' + id + ' ' + key, original_url },
        key,
      )
    }
  }
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  if (total !== captures.length) throw invalidSourceRecord;
  const profile = records.profileall[0].$,
    p = fields(profile, 'Parcel'),
    legal = fields(profile, 'Legal')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal['Legal Description'] || null,

    subdivision: legal['Sub Name'] || null,
  }
  if (p.Class === 'A-A') property.property_usage_type = 'Agricultural'
  if (p.Class === 'D-D') property.property_usage_type = 'Residential'
  const loc = {
    block: legal.Block || /\bBLK ([A-Z0-9-]+)\b/.exec(legal['Legal Description'])?.[1] || null,
    township: null,
    range: null,
    section: null,
    lot: legal['Lot No.'] || null,
  }
  const propertySources = ['profileall']
  await entity('normalized_address', 'normalized_address', situs(p), 'profileall')
  await entity('property', 'property', property, ...propertySources)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', 'location', loc, 'profileall')
  await link('property_has_location', 'property', 'location')
  for (const c of captures) await link('property_has_file', 'property', 'file_' + c.name)
  const values = records.valuesall[0].$
  const current = fields(values, 'Values')
  const prior = grid(values, 'Prior Year Assessments', [
    'Tax Year',
    'Land Value',
    'OBY Value',
    'Building Value',
    'Total Value',
  ])
  function assessment(row, y) {
    const land = money(row['Land Value']),
      building = money(row['Building Value']),
      other = money(row['OBY Value']),
      sum = money(row['Total Value'])
    if (land + building + other !== sum) throw Error('Conflicting assessment total')
    return {
      tax_year: y,
      property_land_amount: land,
      property_building_amount: building + other,
      property_assessed_value_amount: sum,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
  }
  const now = assessment(current, +year)
  now.property_taxable_value_amount = money(current['Total Taxable Value'])
  if (
    now.property_assessed_value_amount - money(current['Deferred Value']) !==
    now.property_taxable_value_amount
  )
    throw Error('Conflicting taxable value')

  const assessments = new Map()
  for (const row of prior) {
    const y = row['Tax Year']
    if (!/^(?:19|20)\d{2}$/.test(y) || +y > +year || assessments.has(y))
      throw invalidSourceRecord;
    if (
      y === year &&
      ['Land Value', 'OBY Value', 'Building Value', 'Total Value'].some(
        (k) => money(current[k]) !== money(row[k]),
      )
    )
      throw invalidSourceRecord;
    assessments.set(y, assessment(row, +y))
  }
  assessments.set(year, now)
  for (const a of assessments.values()) {
    const key = 'tax_' + a.tax_year
    await entity('tax', key, a, 'valuesall')
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file_valuesall')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["commercial","land","land#","oby","residential","residential#","sales","sales#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
