const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  GROVE: 'Grv',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit) && secondary[2] !== clean(unit).replace(/^#/, ''))
    throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    (clean(city) && typeof city !== 'string') ||
    (clean(city) && !/^[A-Z][A-Z '-]*$/.test(clean(city))) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    (clean(zip) && !/^\d{5}(?:-?\d{4})?$/.test(zip)) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city) || null,
    state_code: state,
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

const root = 'https://gis.moorecountync.gov/server/rest/services/Tax/'
const archive = 'Archival_Parcels/MapServer'
const validPin = (id) => typeof id === 'string' && /^(?!0+$)\d{12}$/.test(id)
function request(path, params = {}) {
  const multiValueQueryString = { f: ['json'] }
  for (const [k, v] of Object.entries(params)) multiValueQueryString[k] = [String(v)]
  return { url: root + path, method: 'GET', multiValueQueryString }
}
async function load(id, read) {
  const where = "PIN='" + id + "'"
  const current = 'Tax_Layers/MapServer/0/query'
  async function parcel(name, path, boundary = false) {
    const data = await read(
      name,
      request(path, {
        where,
        outFields: '*',
        returnGeometry: boundary,
        ...(boundary ? { outSR: 4326 } : {}),
      }),
    )
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features) ||
      data.features.length > 1
    )
      throw invalidSourceRecord;
    if (!data.features.length) return null
    const p = data.features[0].attributes
    if (
      p.PIN !== id ||
      !/^\d{8}$/.test(p.PARID) ||
      !Number.isSafeInteger(p.LRK) ||
      p.LRK <= 0 ||
      Number(p.PARID) !== p.LRK ||
      (clean(p.PARID8) && p.PARID8 !== p.PARID)
    )
      throw invalidSourceRecord;
    return { p, data, path, name }
  }
  const live = await parcel('parcel', current, true)
  if (!live) throw Error('Missing Moore parcel')
  const catalog = await read('catalog', request(archive))
  if (catalog.error || !catalog.layers?.length) throw Error('Missing annual parcel index')
  const years = new Map()
  for (const layer of catalog.layers) {
    const year = Number(/^PARCELTAX_(20\d\d)$/.exec(layer.name)?.[1])
    if (!year || years.has(year) || !Number.isSafeInteger(layer.id) || layer.id < 0)
      throw invalidSourceRecord;
    years.set(year, layer.id)
  }
  const rows = []
  let site, addressSource
  for (const year of [...years.keys()].sort((a, b) => b - a)) {
    const row = await parcel('roll' + year, archive + '/' + years.get(year) + '/query')
    if (!row) continue
    const a = row.p
    if (a.PARID !== live.p.PARID) throw Error('Conflicting historical parcel')
    // ADDRESS/CITY/ZIP belong to the owner. Older rolls lack situs fields.
    if (clean(a.PROPNUM) || clean(a.PROPDIR) || clean(a.PROPST)) {
      if (!clean(a.PROPNUM) && site) {
        if (clean(a.PROPST) !== clean(rows.find((r) => r.name === addressSource).p.PROPST))
          throw invalidSourceRecord;
      } else {
        if (
          !clean(a.PROPNUM) ||
          !clean(a.PROPST) ||
          (clean(a.PROPDIR) && !/^(N|S|E|W|NW|NE|SW|SE)$/.test(clean(a.PROPDIR)))
        )
          throw Error('Incomplete situs')
        const found = {
          ...address([a.PROPNUM, a.PROPDIR, a.PROPST].map(clean).join(' '), null, 'NC', null),
          county_name: 'Moore',
        }
        if (site && JSON.stringify(found) !== JSON.stringify(site))
          throw invalidSourceRecord;
        if (!site) {
          site = found
          addressSource = row.name
        }
      }
    }
    rows.push({ ...row, year })
  }
  if (!site) throw invalidSourceRecord;
  const result = { ...live, rows, site, addressSource }
  for (const { year, p: a } of rows) {
    const { LANDVALUE: land, BUILD_VAL: building, TOTAL_VAL: total } = a
    if (
      ![land, building, total].every((n) => Number.isFinite(n) && n >= 0) ||
      Math.abs(land + building - total) > 1
    )
      throw Error('Inconsistent assessment ' + year)
  }

  // TRANSDATE accompanies the deed reference. RECENT_SALEDT may describe a different transfer.
  const day = (v) => {
    if (v == null) return null
    if (!Number.isSafeInteger(v)) throw Error('Invalid transfer date')
    const d = new Date(v).toISOString().slice(0, 10)
    return d > '1900-01-01' && d < '2100-01-01' && v !== 0 ? d : null
  }
  const events = new Map()
  for (const { p, name, path } of [live, ...rows]) {
    const transfer = day(p.TRANSDATE)
    const recent = day(p.RECENT_SALEDT ?? p.RECENT_SAL ?? (name === 'parcel' ? p.VALID_SALESDT : null))
    const book = clean(p.DEED_BOOK),
      page = clean(p.DEED_PAGE)
    const deed = [book, page].every((x) => /^\d+$/.test(x) && Number(x) > 0)
    for (const date of new Set([transfer, recent, day(p.VALID_SALESDT ?? p.VALID_SALE)])) {
      if (!date) continue
      const event = events.get(date) || {
        facts: { ownership_transfer_date: date },
        sources: [],
        deeds: new Map(),
      }
      event.sources.push(name)
      if (date === transfer && deed) event.deeds.set(book + '/' + page, { book, page, name })
      const price = p.RECENT_SALE_PRICE ?? p.RECENT_S_1
      if (date === recent && Number.isFinite(price) && price > 0) {
        if (event.price && price !== event.price) throw invalidSourceRecord;
        event.price = price
        if (date === transfer && deed && !event.check) event.check = { path, book, page }
      }
      if (/\b(?:MULTI|MULTIPLE|PARCELS|TRACTS|LOTS)\b/.test(clean(p.PROP_DESC))) event.multiple = true
      events.set(date, event)
    }
  }
  result.sales = [...events.values()].sort((a, b) =>
    b.facts.ownership_transfer_date.localeCompare(a.facts.ownership_transfer_date),
  )
  for (const [i, event] of result.sales.entries()) {
    if (!event.check || event.multiple || event.deeds.size !== 1) continue
    // Request only a count for this deed in the roll reporting the consideration.
    const { path, book, page } = event.check
    const name = 'references' + (i + 1)
    const refs = await read(
      name,
      request(path, {
        where: "DEED_BOOK='" + book + "' AND DEED_PAGE='" + page + "'",
        returnCountOnly: true,
      }),
    )
    if (refs.error || refs.exceededTransferLimit || !Number.isSafeInteger(refs.count) || refs.count < 1)
      throw Error('Invalid deed count')
    event.sources.push(name)
    if (refs.count === 1) event.facts.purchase_price_amount = event.price
  }

  return result
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const get = (name) => caps.find((x) => x.name === name)?.request
  const id = /^PIN='(\d+)'$/.exec(get('parcel')?.multiValueQueryString?.where?.[0])?.[1]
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
  const { rows, addressSource } = record
  const latest = rows[0]
  const improved = p.YEARBUILT > 0 || p.BUILD_VAL > 0 || clean(p.LAND_STAT) === 'IMPROVED'
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.PROP_DESC) || null,
    property_type: p.YEARBUILT > 0 || (improved && clean(p.CLASS) !== 'RA') ? 'Building' : 'LandParcel',
  }
  if (improved) prop.build_status = 'Improved'
  else if (clean(p.LAND_STAT) === 'VACANT') prop.build_status = 'VacantLand'
  if (Number.isInteger(p.YEARBUILT) && p.YEARBUILT > 1600 && p.YEARBUILT < 2100)
    prop.property_structure_built_year = p.YEARBUILT
  if (['RI', 'RV', 'RA'].includes(clean(p.CLASS))) prop.property_usage_type = 'Residential'
  if (latest.p.TOTLVGAREA > 0 && latest.p.YEARBUILT === p.YEARBUILT)
    prop.livable_floor_area = String(latest.p.TOTLVGAREA)
  await put('property', prop)
  await cite('property', 'property', 'catalog')
  await cite('property', 'property', latest.name)
  await put('normalized_address', site, addressSource)
  await link('property_has_address', 'property', 'normalized_address')
  const legal = clean(p.PROP_DESC)
  await put('location', {
    township: clean(p.TOWNSHIP) || null,
    lot: /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Moore County GIS parcel ' + id,
    original_url:
      root + record.path + '?where=PIN%3D%27' + id + '%27&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_has_file', 'property', 'file')
  for (const { p: a, name, year } of rows) {
    const key = await put(
      'tax',
      {
        tax_year: year,
        property_assessed_value_amount: a.TOTAL_VAL,
        property_land_amount: a.LANDVALUE,
        property_building_amount: a.BUILD_VAL,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      name,
      'tax_' + year,
    )
    await link('property_has_tax', 'property', key)
    await cite('tax', key, 'catalog')
  }
  for (const [i, event] of record.sales.entries()) {
    const key = await put('sales_history', event.facts, event.sources[0], 'sales_history_' + (i + 1))
    for (const name of event.sources.slice(1)) await cite('sales_history', key, name)
    await link('property_has_sales_history', 'property', key)
    let j = 0
    for (const { book, page, name } of event.deeds.values()) {
      const deed = await put('deed', { book, page }, name, 'deed_' + (i + 1) + '_' + ++j)
      await link('sales_history_has_deed', key, deed)
    }
  }
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const data = record.data
  const rings = data.features[0].geometry?.rings
  // The target holds a single exterior ring. Preserve holes and multipart geometry in the capture.
  if (rings?.length === 1) {
    const points = rings[0]
    const first = points[0]
    const last = points[points.length - 1]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      first[0] !== last[0] ||
      first[1] !== last[1] ||
      points.some(
        ([x, y]) => !Number.isFinite(x) || Math.abs(x) > 180 || !Number.isFinite(y) || Math.abs(y) > 90,
      )
    )
      throw Error('Invalid parcel boundary')
    await put('geometry', {
      polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const sqft = Math.round(latest.p['Shape.STArea()'])
  const acres =
    p.TAX_ACRES > 0 ? p.TAX_ACRES : latest.p.DEED_ACRES > 0 ? latest.p.DEED_ACRES : latest.p.CALC_ACRES
  if (acres > 0 || sqft > 0) {
    await put('lot', {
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
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? sqft : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    })
    await cite('lot', 'lot', latest.name)
    await link('property_has_lot', 'property', 'lot')
  }
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let index = 0
  for (const owner of new Set([p.NAME, p.NAME2])) {
    const name = clean(owner).replace(/ (?:ETUX|ETVIR|ETALS|ET AL|AND|&)$/, '')
    if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|COMPANY|ASSOCIATION)$/.test(name)) {
      const key = await put(
        'company',
        { name, sunbiz_document_number: null },
        'parcel',
        'company_' + ++index,
      )
      await link('company_has_property', key, 'property')
      continue
    }
    const suffix = / (JR|SR|II|III|IV)$/.exec(name)?.[1]
    const m = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(
      suffix ? name.slice(0, -suffix.length - 1) : name,
    )
    if (
      !m ||
      /\b(?:COUNTY|TRUSTEES|HOMES|PROPERTIES|REALTY|FAMILY|HOLDINGS|DEVELOPMENT|BANK|HEIRS|UNKNOWN|ET AL|TRUST|ESTATE|TRUSTEE)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'parcel',
      'person_' + ++index,
    )
    await link('person_has_property', key, 'property')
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
