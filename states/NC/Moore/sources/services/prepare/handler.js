const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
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

function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected exactly one Moore parcel')
  const p = data.features[0].attributes
  if (
    !/^(?!0+$)\d{12}$/.test(id) ||
    p.parno !== id ||
    p.stcntyfips !== '37125' ||
    p.cntyname !== 'Moore' ||
    p.stfips !== '37' ||
    p.cntyfips !== '125' ||
    p.nparno !== '37125_' + id ||
    p.sstate !== 'NC'
  )
    throw Error('Conflicting parcel or jurisdiction')
  if (!['Y', 'N'].includes(p.struct)) throw Error('Unknown structure status')
  const site = address(p.siteadd, p.scity, p.sstate, p.szip, p.sunit)
  for (const [raw, expected] of [
    [p.saddno, site.street_number],
    [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name],
    [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
  ]) {
    if (clean(raw) && clean(raw) !== clean(expected)) throw Error('Conflicting dedicated situs field')
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Conflicting dedicated street')
  return { p, site: { ...site, county_name: 'Moore' } }
}

function lastSale(p) {
  // ArcGIS Last Sale Date only. Transform Date and deed reference are not sale dates.
  if (p.saledate == null) return null
  if (!Number.isSafeInteger(p.saledate) || Math.abs(p.saledate) < 100000000) return null
  const date = new Date(p.saledate).toISOString().slice(0, 10)
  if (date <= '1900-01-01' || date >= '2100-01-01') return null
  if (clean(p.saledatetx) && clean(p.saledatetx).replace(/-/g, '') !== date.replace(/-/g, ''))
    throw Error('Conflicting Last Sale Date text')
  return date
}

async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0+$)\d{12}$/.test(input.parcel_id)
  )
    throw Error('Expected only a Moore parcel number as parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: ["stcntyfips='37125' AND parno='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('OneMap HTTP ' + response.status)
  const { p } = parcel(response.json(), id)
  lastSale(p)
  await tools.capture.save('parcel', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
