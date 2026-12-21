import { load } from 'cheerio'
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const pinPattern = /^[A-Z]\d{13}$/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function address(line, unit = '') {
  const street = clean(line).toUpperCase()
  const invalid = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(street)
  const extra = clean(unit).toUpperCase().replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '')
  if (!m || invalid.test(street) || invalid.test(extra) ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(extra)) ||
      (extra && m[3] && m[3] !== extra) || /^0+$/.test(extra || m[3] || ''))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: extra || m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Butler', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://propertysearch.bcohio.gov/datalets/datalet.aspx'
function rows($, table) {
  return $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(row => row.some(Boolean))
}
function table($, prefix) {
  const found = $('table[id]').toArray().filter(t => $(t).attr('id').startsWith(prefix))
  if (found.length !== 1) throw Error('Missing or duplicate ' + prefix)
  return rows($, found[0])
}
function fields($, prefix) {
  const pairs = table($, prefix).filter(r => r[0])
  if (new Set(pairs.map(r => r[0])).size !== pairs.length || pairs.some(r => r.length !== 2))
    throw Error('Conflicting ' + prefix + ' fields')
  return Object.fromEntries(pairs)
}

function identify($, mode, pin, year, profile) {
  const line = clean($('h1 td.DataletHeaderBottom[align=right]').text())
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdJur').val() !== '000' ||
      $('#hdTaxYear').val() !== year || $('#hdCard').val() !== '1' ||
      $('a.NavArrows[title="next page"]').length)
    throw invalidSourceRecord;
  if (mode === 'profileall') {
    const parcel = fields($, 'Parcel')
    if (parcel['Parcel Id'] !== pin || parcel.Address !== line ||
        !Object.hasOwn(parcel, 'Building/Unit #') || parcel['Taxing District'] !== pin.slice(0,3))
      throw invalidSourceRecord;
    return {line, parcel, site: address(line, parcel['Building/Unit #'])}
  }
  if (line !== profile.line) throw Error('Conflicting property address')
}

const modes = ['profileall', 'sales']

function number(value) {
  if (value == null || value === '') return null
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\$?\.\d+$/.test(value))
    throw Error('Invalid number ' + value)
  return Number(value.replace(/[$,]/g, ''))
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_to_' + to})
  const source = mode => 'source_http_request_' + mode
  async function emit(type, key, facts, ...sources) {
    await writeJson(key, facts)
    for (const mode of sources) await link(type + '_has_source_http_request', key, source(mode))
  }

  const captures = input.captures.captures
  if (captures.length !== modes.length) throw invalidSourceRecord;
  const pages = {}
  let profile, pin, year
  for (const mode of modes) {
    const name = mode.replaceAll('_', '-')
    const request = captures.find(c => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    if (request?.method !== 'GET' || request.url !== url || q?.mode?.join() !== mode ||
        q.pin?.join() !== pin || q.taxyr?.join() !== year || q.jur?.join() !== '000' ||
        q.UseSearch?.join() !== 'no' || Object.keys(q).length !== 5)
      throw invalidSourceRecord;
    const $ = load(await readCapture(name))
    const page = identify($, mode, pin, year, profile)
    if (page) profile = page
    pages[mode] = $
    await writeJson(source(mode), request)
    await link('source_http_request_has_source_document', source(mode), input.capture_documents[name])
    const file = 'file_' + mode
    await emit('file', file, {
      name: 'Butler County Auditor ' + pin + ' ' + mode.replaceAll('_', ' '),
      original_url: url + '?' + Object.entries(q).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
    }, mode)
  }
  const p = pages.profileall, parcel = profile.parcel
  const legal = fields(p, 'Owner and Legal')
  const dwelling = fields(p, 'Dwelling')
  const usage = {RESIDENTIAL:'Residential', COMMERCIAL:'Commercial', INDUSTRIAL:'Industrial', AGRICULTURAL:'Agricultural'}[parcel.Class]
  const use = parcel['Land Use Code**']
  const single = usage === 'Residential' && / - SINGLE FAMILY DWELLING\b/.test(use)
  const built = number(dwelling['Year Built'])
  const area = number(dwelling['Total Living Area (Sq. Ft.)'])
  if (built && (!Number.isInteger(built) || built < 1700 || built > Number(year)))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: pin, property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: clean([legal['Legal 1'], legal['Legal 2'], legal['Legal 3']].join(' ')) || null,
    property_usage_type: usage, property_structure_built_year: built || undefined,
    livable_floor_area: area >= 10 ? String(area) : undefined,
    build_status: built ? 'Improved' : /VACANT LAND/.test(use) ? 'VacantLand' : undefined
  }
  await emit('property', 'property', property, 'profileall')
  await emit('normalized_address', 'normalized_address', profile.site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')
  for (const mode of modes) await link('property_has_file', 'property', 'file_' + mode)
  const location = {township: null, range: null, section: null, block: null}
  await emit('location', 'location', location, 'profileall')
  await link('property_has_location', 'property', 'location')

  const [header, ...history] = table(pages.sales, 'Transfers')
  const [short, ...summary] = table(p, 'Transfers')
  if (header.join('|') !== 'Date|Type|Sale Amount|Trans #|Seller|Buyer' ||
      short.join('|') !== 'Date|Sale Amount' || !history.length || !summary.length ||
      summary.length > history.length) throw invalidSourceRecord;
  const seen = new Set()
  let previous
  for (const [i, row] of history.entries()) {
    const [date, , amount, transfer] = row
    const [day, mon, y] = date.split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(mon) + 1
    const iso = y + '-' + String(month).padStart(2, '0') + '-' + day
    if (row.length !== 6 || !/^\d\d-[A-Z]{3}-\d{4}$/.test(date) ||
        new Date(iso).toISOString().slice(0,10) !== iso || iso < '1800-01-01' ||
        iso === '1899-12-30' || y > year || (previous && iso > previous) ||
        seen.has(date + '|' + transfer)) throw invalidSourceRecord;
    seen.add(date + '|' + transfer)
    previous = iso
    if (summary[i] && (summary[i][0] !== date || number(summary[i][1]) !== number(amount)))
      throw invalidSourceRecord;
    // Trans # denotes the transfer, not a recorder instrument. Neither
    // table establishes the parcel count or the allocation of consideration.
    const key = 'sales_history_' + (i+1)
    await emit('sales_history', key, {ownership_transfer_date: iso}, 'sales', ...(summary[i] ? ['profileall'] : []))
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (i === 0) await link('sales_history_has_file', key, 'file_sales')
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
  const other = new Set(["commercial","land","oby","rate-distribution","residential","tax-info-all","value-history"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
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
