const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const root = 'https://gis.lincolncountync.gov/server/rest/services/Tax/'
const main = 'Server_TaxParcelViewerSP/MapServer/0'
const validPin = (x) => typeof x === 'string' && /^[1-9]\d{9}(?:\d{3})?$/.test(x)
function spec(path, where, count = false) {
  return {
    method: 'GET',
    url: root + path + '/query',
    multiValueQueryString: {
      where: [where],
      f: ['json'],
      ...(count
        ? { returnCountOnly: ['true'] }
        : { outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'] }),
    },
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
async function load(id, read) {
  const filter = "PIN = '" + id + "'"
  const data = await read('parcel', spec(main, filter))
  const list = rows(data),
    p = list[0]
  if (
    list.length !== 1 ||
    p.PIN !== id ||
    !/^(?!0+$)\d{5,6}$/.test(p.AKPAR_) ||
    p.PARCELID !== p.AKPAR_ ||
    p.SUBPAR !== 'No' ||
    !['YES', 'NO'].includes(p.VACANT)
  )
    throw invalidSourceRecord;
  const site = address(p.PHYSICALADDR)
  if (String(p.STREETNUM) !== site.street_number || clean(p.STREETNAME) !== site.street_name)
    throw invalidSourceRecord;
  const result = { p, site, data }
  // The card's Sales History table also contains conversion, split and combination events.
  const table = 'LandReport/MapServer/13'
  const history = rows(await read('history', spec(table, filter)))
  result.sales = []
  for (const a of history) {
    if (a.PIN !== id || a.AMPAR !== p.AKPAR_ || a.AKPAR_ !== p.AKPAR_)
      throw invalidSourceRecord;
    if (/^(CNV|CVT|SPL|CMB)$/.test(a.AMSALI)) continue
    const date = String(a.AMDTSL).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date <= '1900-01-01' ||
      date >= '2100-01-01' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const facts = { ownership_transfer_date: date }
    const book = clean(a.AMDBOK),
      page = clean(a.AMDPGE)
    let proof
    // Count references to this deed in the same sales table, without loading other parcels.
    if (
      a.AMSLAM > 0 &&
      Number.isFinite(a.AMSLAM) &&
      [book, page].every((x) => /^[1-9]\d*$/.test(x)) &&
      !/MULTI|MULTIPLE|PARCELS|TRACTS/.test(clean(a.AMDNAM))
    ) {
      proof = 'references' + (result.sales.length + 1)
      const refs = await read(
        proof,
        spec(table, "AMDBOK = '" + book + "' AND AMDPGE = '" + page + "'", true),
      )
      if (
        refs.error ||
        refs.exceededTransferLimit ||
        !Number.isSafeInteger(refs.count) ||
        refs.count < 1
      )
        throw Error('Invalid deed count')
      if (refs.count === 1) facts.purchase_price_amount = a.AMSLAM
    }
    result.sales.push({ a, book, page, facts, proof })
  }
  result.sales.sort((x, y) => y.a.AMDTSL - x.a.AMDTSL)
  if (!result.sales.length) throw invalidSourceRecord;
  return result
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const get = (name) => caps.find((x) => x.name === name)?.request
  const id = /^PIN = '(\d+)'$/.exec(get('parcel')?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !validPin(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const r = get(name),
      q = r?.multiValueQueryString,
      want = expected.multiValueQueryString
    if (
      used.has(name) ||
      r?.method !== 'GET' ||
      r.url !== expected.url ||
      Object.keys(q || {}).length !== Object.keys(want).length ||
      Object.keys(want).some((k) => JSON.stringify(want[k]) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected GIS capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, r)
    return JSON.parse(await readCapture(name))
  })
  if (caps.length !== used.size) throw Error('Unexpected evidence')
  const { p, site } = record
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const cite = (type, key, name) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.TYPE) || null,
    property_type: p.VACANT === 'YES' ? 'LandParcel' : 'Building',
  }
  if (clean(p.SBDIVN)) prop.subdivision = clean(p.SBDIVN)
  if (clean(p.ZONING)) prop.zoning = clean(p.ZONING)
  const use = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.AKRDC6)]
  if (use) prop.property_usage_type = use
  //BUILDING
  await put('property', prop)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    township: clean(p.TOWNSHIP) || null,
    lot: clean(p.LOTS) || null,
    block: null,
    section: null,
    range: null,
  }
  if (location.township || location.lot) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('file', {
    name: 'Lincoln County Summary Property Record Card ' + p.AKPAR_,
    original_url:
      'https://gis.lincolncountync.gov/taxparcelviewer/assets/Lincoln/PropertyReport.htm?' + p.AKPAR_,
  })
  await link('property_has_file', 'property', 'file')
  await cite('property', 'property', 'history')
  for (const [i, { a, book, page, facts, proof }] of record.sales.entries()) {
    const key = await put('sales_history', facts, 'history', 'sales_history_' + (i + 1))
    if (!i) await link('sales_history_has_file', key, 'file')
    if (proof) await cite('sales_history', key, proof)
    if (!i) await link('property_has_sales_history', 'property', key)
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
  const other = new Set(["major","misc","names"])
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
