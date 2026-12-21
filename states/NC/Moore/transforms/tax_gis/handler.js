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
  for (const { p: a, name, year, path } of rows) {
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
    const file = await put(
      'file',
      {
        name: 'Moore County tax roll ' + year + ' ' + id,
        original_url:
          root + path + '?where=PIN%3D%27' + id + '%27&outFields=%2A&returnGeometry=false&f=json',
      },
      name,
      'file_' + year,
    )
    await link('tax_has_file', key, file)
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
  const other = new Set(["references#"])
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
