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
const url = 'https://gis.mcohio.org/server/rest/services/VantagePoints/AUDGIS_B1/MapServer/7/query'
const where = (pin) => "SDE.mc_parcel_polygon.TAXPINNO='" + pin + "'"
function record(data, pin) {
  const attrs = data.features?.[0]?.attributes
  if (
    !pinPattern.test(pin) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    attrs?.['SDE.mc_parcel_polygon.TAXPINNO'] !== pin ||
    attrs['SDE.WEB_CAMA.PARID'] !== pin
  )
    throw invalidSourceRecord;
  const a = Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.split('.').pop(), clean(v)]))
  const site = address(a.PARLOC)
  const street = [a.LOC_NBR, a.LOC_DIR, a.LOC_STREET, a.LOC_SUFFIX].filter(Boolean).join(' ')
  if (
    street !== a.PARLOC ||
    (a.LOC_FADDRESS && a.LOC_FADDRESS !== street) ||
    (a.K_PID && a.K_PID !== pin) ||
    (a.ADDR_CNT && a.ADDR_CNT !== '1') ||
    (a.LOC_STATE && a.LOC_STATE !== 'OH') ||
    (a.LOC_CITY && (invalid.test(a.LOC_CITY) || !/^[A-Z '-]+$/.test(a.LOC_CITY))) ||
    (a.LOC_ZIP && !/^45\d{3}$/.test(a.LOC_ZIP)) ||
    (a.LOC_ZIP4 && (!a.LOC_ZIP || !/^\d{4}$/.test(a.LOC_ZIP4)))
  )
    throw invalidSourceRecord;
  site.postal_code = a.LOC_ZIP || null
  site.plus_four_postal_code = a.LOC_ZIP4 || null
  site.city_name = a.LOC_CITY || null
  return { a, site }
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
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
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('source'))
  const pin = data.features?.[0]?.attributes?.['SDE.mc_parcel_polygon.TAXPINNO']
  const { a, site } = record(data, pin)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    q?.where?.join() !== where(pin) ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'false' ||
    q.f?.join() !== 'json' ||
    Object.keys(q).length !== 4
  )
    throw invalidSourceRecord;
  await document('source', request, 'Montgomery County Auditor GIS ' + pin)
  const propertySources = ['source'],
    addressSources = propertySources
  const legal = clean([a.LEGAL1, a.LEGAL2, a.LEGAL3].join(' '))
  const single = ['510', '511'].includes(a.LUC) && a.CLASS === 'R'
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[a.CLASS]
  const built = num(a.DWEL_YRBLT),
    area = num(a.DWEL_SFLA),
    totalArea = undefined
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
  const [m, d, y] = a.SALE_DATE.split('/')
  // The conveyance total is not allocated to this parcel.
  await emit('sales_history', 'sales_history', { ownership_transfer_date: dateOf(y, m, d) }, 'source')
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file_source')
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
  const input = context.input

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
