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
    throw Error('Ambiguous secondary address')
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
    throw Error('Ambiguous or incomplete address')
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
      throw Error('Ambiguous Moore PIN')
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
      throw Error('Conflicting parcel identifiers')
    return { p, data, path, name }
  }
  const live = await parcel('parcel', current, false)
  if (!live) throw Error('Missing Moore parcel')
  const catalog = await read('catalog', request(archive))
  if (catalog.error || !catalog.layers?.length) throw Error('Missing annual parcel index')
  const years = new Map()
  for (const layer of catalog.layers) {
    const year = Number(/^PARCELTAX_(20\d\d)$/.exec(layer.name)?.[1])
    if (!year || years.has(year) || !Number.isSafeInteger(layer.id) || layer.id < 0)
      throw Error('Unexpected tax archive layer')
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
          throw Error('Conflicting street in earlier roll')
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
          throw Error('Conflicting property addresses')
        if (!site) {
          site = found
          addressSource = row.name
        }
      }
    }
    rows.push({ ...row, year })
  }
  if (!site) throw Error('No numbered situs on Moore tax rolls')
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
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !validPin(input.parcel_id)
  )
    throw Error('Expected Moore PIN as parcel_id only')
  await load(input.parcel_id, async (name, request) => {
    const response = await tools.http.request(request)
    if (response.status !== 200) throw Error('Moore GIS HTTP ' + response.status)
    const data = response.json()
    await tools.capture.save(name, response)
    return data
  })
}
