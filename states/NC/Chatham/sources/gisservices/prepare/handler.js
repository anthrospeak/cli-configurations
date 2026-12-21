const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{7}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Chatham situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Chatham',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint =
  'https://gisservices.chathamcountync.gov/opendataagol/rest/services/Cadastral/Chatham_PropertyImprovements/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw Error('Missing or incomplete Chatham record')
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const site = street(p.physical_street_address, p.community_name)
  const seen = new Set()
  for (const r of rows) {
    if (
      !parcelPattern.test(id) ||
      r.parcel_number !== id ||
      r.parcel_number_short !== String(Number(id)) ||
      !Number.isInteger(r.OBJECTID) ||
      seen.has(r.OBJECTID)
    )
      throw Error('Parcel identifier or feature conflict')
    seen.add(r.OBJECTID)
    for (const field of [
      'physical_street_address',
      'community_name',
      'parcel_year',
      'alternate_parcel_number',
      'legal_desc1',
      'zoning',
      'township_name',
      'jan1_total_ASV',
      'gross_current_acres',
    ]) {
      if (clean(r[field]) !== clean(p[field])) throw Error('Conflicting ' + field)
    }
    if (clean(r.site_address) && clean(r.site_address) !== clean(p.physical_street_address))
      throw Error('Improvement site or unit mismatch')
  }
  if (new Set(rows.map((r) => r.building_id)).size !== rows.length) throw Error('Duplicate CAMA building')
  assessment(p)
  return { rows, p, site }
}

function assessment(p) {
  if (!Number.isInteger(p.parcel_year) || p.parcel_year < 1901 || p.parcel_year > 2099)
    throw Error('Missing tax year')
  for (const key of ['FMV', 'ASV']) {
    const [land, building, total] = ['land', 'bldg', 'total'].map((x) => p['jan1_' + x + '_' + key])
    if (
      ![land, building, total].every((v) => Number.isFinite(v) && v >= 0) ||
      Math.abs(land + building - total) > 1
    )
      throw Error('Conflicting January assessment')
  }
  return {
    tax_year: p.parcel_year,
    property_assessed_value_amount: p.jan1_total_ASV,
    property_land_amount: p.jan1_land_ASV,
    property_building_amount: p.jan1_bldg_ASV,
    property_market_value_amount: p.jan1_total_FMV,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
function district(p) {
  const name = clean(p.tax_district_desc)
  const category = /FIRE DIST/.test(name) ? 'Fire District' : / CITY$/.test(name) ? 'Municipal' : null
  return { name, category }
}
function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !parcelPattern.test(input.parcel_id)
  )
    throw Error('Expected only a seven-digit Chatham parcel_id string')
  return input.parcel_id
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: ["parcel_number='" + id + "'"],
      outFields: ['*'],
      f: ['json'],
      returnGeometry: ['true'],
      outSR: ['4326'],
    },
  })
  if (response.status !== 200) throw Error('Chatham GIS HTTP ' + response.status)
  parcel(response.json(), id)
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
