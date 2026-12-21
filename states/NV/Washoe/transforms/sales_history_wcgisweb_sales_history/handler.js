const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/Assessor_GSACAMA/MapServer/27/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw invalidSourceRecord;

  return a
}

function transfers(a) {
  const result = []
  for (const suffix of ['', '2']) {
    const ms = a['SALEDATE' + suffix],
      price = a['SALEPRICE' + suffix],
      instrument = a['instr_num' + suffix]
    if (ms == null || ms <= Date.UTC(1900, 0, 1)) continue
    if (!Number.isSafeInteger(ms) || ms % 86400000 || ms > Date.now()) throw invalidSourceRecord;
    const date = new Date(ms).toISOString().slice(0, 10)
    const tests = []
    if (Number.isSafeInteger(price) && price > 0) {
      if (
        typeof instrument === 'string' &&
        /^[0-9A-Za-z-]+$/.test(instrument) &&
        !/^0+$/.test(instrument)
      ) {
        tests.push("instr_num='" + instrument + "'", "instr_num2='" + instrument + "'")
      }
      for (const s of ['', '2'])
        tests.push('(SALEPRICE' + s + '=' + price + ' AND SALEDATE' + s + "='" + date + "')")
    }
    result.push({ date, price, filter: tests.join(' OR ') })
  }
  if (result.length === 2 && result[0].date < result[1].date) throw invalidSourceRecord;
  return result
}

// A price repeated on other parcels may be consideration for the whole group.
// Fetch only the aggregate count on this same layer.
const countQuery = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function validCount(result) {
  if (
    result.error ||
    result.exceededTransferLimit ||
    !Number.isSafeInteger(result.count) ||
    result.count < 1
  )
    throw Error('Missing or inconsistent sale count')
  return result.count
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:UNKNOWN|N\/A|NONE|TBD|NULL|NOT AVAILABLE|_?UNSPECIFIED|VACANT|NO ADDRESS|UNASSIGNED|UNDESIGNATED|PRIVATE|UNK|ADDRESS UNKNOWN|0+)$/i
const direction = /^(?:N|S|W|E|NW|NE|SW|SE)$/
const suffixes =
  'ST RD LN DR PL ROW CIR CT AVE WAY TER HWY TRL LOOP PKWY BLVD SQ PT PLZ VW RUN PASS CV PATH ALY HTS XING RDG PARK GLN'.split(
    ' ',
  )
function address(raw, city, zip) {
  let line = clean(raw)
  const unit = /(?:\s+(?:UNIT|STE|APT|SUITE)\s+|\s*#\s*)([A-Z0-9-]+)$/.exec(line)
  if (unit) line = line.slice(0, unit.index).trim()
  if (
    /[#,;&/]|(?:^| )(?:UNIT|STE|APT|SUITE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NOT AVAILABLE|VACANT|TBD|UNK|NULL|NONE)(?: |$)/.test(
      line,
    ) ||
    missing.test(unit?.[1] ?? '')
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Invalid street number')
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes.includes(words.at(-1)) ? words.pop() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    direction.test(name) ||
    /\s\d+$/.test(name) ||
    /^P\.?O\.? BOX\b/.test(name) ||
    suffixes.includes(name)
  )
    throw Error('Missing or ambiguous street')
  if (city && (!/^[A-Z .'-]+$/.test(city) || missing.test(city))) throw Error('Invalid situs city')
  if (zip && !/^89\d{3}$/.test(zip)) throw Error('Invalid situs ZIP')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Washoe',
    state_code: 'NV',
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let seq = 0,
    expected = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function evidence(name, query) {
    const entries = captures.filter((c) => c.name === name)
    const req = entries[0]?.request,
      q = req?.multiValueQueryString
    if (
      entries.length !== 1 ||
      !input.capture_documents[name] ||
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected Washoe request')
    expected++
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, entity, key = type, refs = ['parcel']) {
    await writeJson(key, entity)
    for (const ref of refs)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
    return key
  }

  const a = parcel(JSON.parse(await readCapture('parcel')))
  const query = parcelQuery(String(a.APN))
  await evidence('parcel', query)
  const raw = clean(a.ADDRESS)
  const number = clean(a.STREET_NUM),
    dir = clean(a.STREET_DIR),
    street = clean(a.STREET)
  const site = address(raw, clean(a.CITY), clean(a.ZIP))
  if (
    !number ||
    !street ||
    site.street_number !== number ||
    clean(site.street_pre_directional_text) !== dir ||
    ![
      site.street_name,
      [site.street_name, site.street_suffix_type].filter(Boolean).join(' ').toUpperCase(),
    ].includes(street)
  )
    throw invalidSourceRecord;
  const meaningful = (v) => (clean(v) && !missing.test(clean(v)) ? String(v).trim() : null)
  const property = {
    parcel_identifier: a.STRAP,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (a.LAND_USE === '200') {
    property.property_usage_type = 'Residential'
    property.property_type = 'SingleFamily'
  }
  const zoning = meaningful(a.ZONING)
  if (zoning) property.zoning = zoning
  const sub = meaningful(a.SUBNAME)
  if (sub) property.subdivision = sub
  const built = a.BLDG_YEAR
  if (Number.isInteger(built) && built > 1700 && built <= new Date().getUTCFullYear()) {
    property.property_structure_built_year = built
    property.build_status = 'Improved'
  }
  if (Number.isSafeInteger(a.UNITS) && a.UNITS > 0) property.number_of_units = a.UNITS
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const loc = {
    township: meaningful(a.TOWNSHIP),
    range: meaningful(a.RANGE),
    section: meaningful(a.SECTION_),
    lot: meaningful(a.LOT),
    block: null,
  }
  if (Object.values(loc).some(Boolean)) {
    await emit('location', loc)
    await link('property_has_location', 'property', 'location')
  }
  const original_url =
    url +
    '?' +
    Object.entries(query)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
  await emit('file', { name: 'Washoe County parcel ' + a.PIN, original_url })
  await link('property_has_file', 'property', 'file')

  const sales = transfers(a)
  if (!sales.length) throw noPublishedTransfer;
  for (const [i, s] of sales.entries()) {
    const sale = { ownership_transfer_date: s.date },
      refs = ['parcel']
    if (s.filter) {
      const name = 'count' + i
      await evidence(name, countQuery(s.filter))
      refs.push(name)
      if (validCount(JSON.parse(await readCapture(name))) === 1) sale.purchase_price_amount = s.price
    }
    const key = await emit('sales_history', sale, 'sales_history_' + i, refs)
    // Sales History permits one primary property edge. Every row retains its evidence.
    if (!i) await link('property_has_sales_history', 'property', key)
    if (!i) await link('sales_history_has_file', key, 'file')
  }

  if (captures.length !== expected) throw invalidSourceRecord;
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
