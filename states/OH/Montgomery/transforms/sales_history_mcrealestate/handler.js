import { load } from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid =
  /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(
    ' ',
  )
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
    line,
  )
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(
      (s) =>
        directions.test(s) || !/[A-Z]/.test(s) || /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Montgomery',
    state_code: 'OH',
    country_code: 'US',
  }
}
const url = 'https://www.mcrealestate.org/datalets/datalet.aspx'
function query(mode, pin, year) {
  return { mode: [mode], UseSearch: ['no'], pin: [pin], jur: ['000'], taxyr: [year] }
}
function identify($, mode, pin, year, street) {
  const line = clean($('td.DataletHeaderBottom[align=left]').text())
  if (
    !pinPattern.test(pin) ||
    !/^20\d{2}$/.test(year) ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
    $('#hdPin').val() !== pin ||
    $('#hdXPin').val() !== pin ||
    $('#hdCard').val() !== '1' ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdJur').val() !== '000' ||
    $('#hdTaxYear').val() !== year ||
    $('#hdXTaxYr').val() !== year ||
    !line.startsWith('PARCEL LOCATION: ') ||
    (street && street !== line) ||
    (mode !== 'sales' && $('a.NavArrows[title="next page"]').length)
  )
    throw invalidSourceRecord;
  address(line.slice(17))
  return line
}
const modes = ['profileall', 'sales']
function page(name, pin, year) {
  const prior = name === 'prior' || name === 'detail'
  const mode = { prior: 'profileall', detail: 'treas_detail' }[name] || name
  const roll = prior ? String(+year - 1) : year
  return { mode, roll, params: query(mode, pin, roll) }
}
function num(s) {
  if (s == null || s === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(s) || !/\d/.test(s))
    throw Error('Invalid number')
  return Number(s.replace(/[$,]/g, ''))
}

function dateOf(y, m, d) {
  const iso = [y, m, d].join('-')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    iso < '1800-01-01' ||
    iso === '1899-12-30' ||
    iso > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  return iso
}
function rows($, table) {
  if (table.length !== 1) throw Error('Missing or duplicate record table')
  return table
    .children('tbody,thead,tfoot')
    .children('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => clean($(td).text())),
    )
    .filter((r) => r.some(Boolean))
}
function fields(data) {
  const pairs = data.filter((r) => r[0])
  if (pairs.some((r) => r.length !== 2) || new Set(pairs.map((r) => r[0])).size !== pairs.length)
    throw Error('Inconsistent record fields')
  return Object.fromEntries(pairs)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures.map((c) => ({ ...c, name: c.name.replaceAll('-', '_') }))
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name.replaceAll('_', '-')],
    )
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
    await emit('file', 'file_' + name, { name: title, original_url: request.url + '?' + query }, name)
  }
  async function emit(type, key, facts, ...names) {
    await writeJson(key, facts)
    for (const name of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  function link(type, from, to) {
    return writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  }
  if (captures.length !== modes.length) throw invalidSourceRecord;
  const pages = {}
  let pin, year, street
  for (const label of modes) {
    const name = label
    const req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    const { mode, roll, params } = page(label, pin, year)
    if (
      req?.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== 5 ||
      Object.keys(params).some((k) => q[k]?.join() !== params[k][0])
    )
      throw Error('Auditor query conflict')
    const $ = load(await readCapture(name.replaceAll('_', '-')))
    street = identify($, mode, pin, roll, street)
    pages[name] = $
    await document(
      name,
      req,
      'Montgomery County Auditor ' + pin + ' ' + roll + ' ' + mode.replaceAll('_', ' '),
    )
  }
  const profile = pages.profileall
  const site = address(street.slice(17))
  const propertySources = ['profileall'],
    addressSources = captures.map((c) => c.name)
  const lines = rows(profile, profile('#Legal'))
  const info = fields(lines)
  if (lines[0]?.[0] !== 'Legal Description' || !info['Land Use Description'])
    throw Error('Missing legal description section')
  const legal = clean(
    lines
      .slice(
        0,
        lines.findIndex((r) => r[0] === 'Land Use Description'),
      )
      .map((r) => r[1])
      .join(' '),
  )
  const use = info['Land Use Description']
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[use[0]]
  const single = /^R - SINGLE FAMILY(?: DWELLING)?(?:,|$)/.test(use)
  const b = fields(rows(profile, profile('#Building')))
  const built = num(b['Year Built']),
    area = num(b['Square Feet of Living Area'])
  const totalArea = num(b['Total Square Footage'])
  if (built && (!Number.isInteger(built) || built < 1700 || built > new Date().getUTCFullYear() + 1))
    throw invalidSourceRecord;
  await emit(
    'property',
    'property',
    {
      parcel_identifier: pin,
      property_type: single ? 'SingleFamily' : 'LandParcel',
      property_legal_description_text: legal || null,
      property_usage_type: usage,
      property_structure_built_year: built || undefined,
      build_status: built ? 'Improved' : undefined,
      livable_floor_area: area ? String(area) : undefined,
      total_area: totalArea ? String(totalArea) : undefined,
    },
    ...propertySources,
  )
  await emit('normalized_address', 'normalized_address', site, ...addressSources)
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    'location',
    { township: null, range: null, section: null, block: null },
    ...addressSources,
  )
  await link('property_has_location', 'property', 'location')
  for (const { name } of captures) await link('property_has_file', 'property', 'file_' + name)
  const [columns, ...summary] = rows(profile, profile('#Sales'))
  const source = pages.sales
  const [hdr, ...history] = rows(source, source('#Sales'))
  if (
    hdr?.join('|') !== 'Date|Sale Price|Deed Reference|Seller|Buyer' ||
    columns.join() !== hdr.join() ||
    !history.length ||
    summary.length > history.length ||
    JSON.stringify(summary) !== JSON.stringify(history.slice(-summary.length))
  )
    throw invalidSourceRecord;
  let next
  const seen = new Set()
  for (const [i, row] of history.reverse().entries()) {
    const [date, price, ref] = row
    const [day, mon, yy] = date.split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(mon) + 1
    if (row.length !== 5 || !/^\d\d-[A-Z]{3}-\d\d$/.test(date) || !month || seen.has(date + '|' + ref))
      throw invalidSourceRecord;
    seen.add(date + '|' + ref)
    const y = +yy > +year.slice(-2) ? '19' + yy : '20' + yy
    if (/^(19|20)\d{10}$/.test(ref) && Math.abs(+ref.slice(0, 4) - Number(y)) > 1)
      throw Error('Ambiguous transfer century')
    const daySold = dateOf(y, String(month).padStart(2, '0'), day)
    if (next && daySold > next) throw Error('Conflicting transfer order')
    next = daySold
    const key = 'sales_history_' + (i + 1)
    const refs = ['sales']
    if (i < summary.length) refs.push('profileall')
    // Neither sale grid establishes the parcel count or allocates the total.
    await emit('sales_history', key, { ownership_transfer_date: daySold }, ...refs)
    if (ref) {
      const file = 'file_reference_' + (i + 1)
      const original_url =
        url + '?mode=sales&UseSearch=no&pin=' + encodeURIComponent(pin) + '&jur=000&taxyr=' + year
      await emit(
        'file',
        file,
        { name: 'Montgomery County deed reference ' + ref + ' ' + daySold, original_url },
        'sales',
      )
      await link('property_has_file', 'property', file)
    }
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file_sales')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["land","land-#","sales-#","value-hist"])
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
