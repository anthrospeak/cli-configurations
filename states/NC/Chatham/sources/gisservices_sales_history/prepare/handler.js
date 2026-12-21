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
  'https://gisservices.chathamcountync.gov/opendataagol/rest/services/Cadastral/Chatham_PropertySales/MapServer/0/query'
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
  history(rows)
  return { rows, p, site }
}

function history(rows) {
  const events = []
  for (const r of rows) {
    if (
      (r.status != null && r.status !== 'A') ||
      r.deleted_date != null ||
      /^(SPLIT|MERGE|COMBINE|PLAT)$/.test(clean(r.sale_type_desc))
    )
      continue
    if (
      !Number.isSafeInteger(r.date_of_sale) ||
      r.date_of_sale <= Date.UTC(1900, 0, 1) ||
      r.date_of_sale === 0 ||
      r.date_of_sale >= Date.UTC(2100, 0, 1)
    )
      throw Error('Invalid sale date')
    const entry = { ownership_transfer_date: new Date(r.date_of_sale).toISOString().slice(0, 10) }
    // Invalid study sales can repeat a single deed's gross consideration across
    // several lots. Keep the transfer but do not apportion those amounts.
    if (
      r.valid_sale_flag === 'Y' &&
      Number.isFinite(r.gross_selling_price) &&
      r.gross_selling_price > 0 &&
      r.net_selling_price === r.gross_selling_price &&
      !r.reason &&
      !r.adjustment &&
      !r.personal_property &&
      r.book &&
      r.page &&
      rows.filter((x) => x.book === r.book && x.page === r.page).length === 1 &&
      !/\b(?:MULTI|MULTIPLE|PARTIAL|COMBINED|LOTS|PARCELS|TRACTS|BULK|PACKAGE)\b/.test(
        clean([r.notes, r.sale_type_desc, r.legal_desc1].join(' ')),
      )
    )
      entry.purchase_price_amount = r.gross_selling_price
    events.push(entry)
  }
  if (!events.length) throw Error('No active dated transfers')
  return events.sort(
    (a, b) =>
      b.ownership_transfer_date.localeCompare(a.ownership_transfer_date) ||
      Number(b.purchase_price_amount != null) - Number(a.purchase_price_amount != null),
  )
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
      returnGeometry: ['false'],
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
