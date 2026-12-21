const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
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
    /^99999/.test(part[1]) ||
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
    throw Error('Invalid Wilson situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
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

const endpoint = 'https://gis.wilson-co.com/arcgis/rest/services/Templets/ARCGIS_Templet/MapServer/41/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Wilson tax parcel')
  const p = data.features[0].attributes
  if (
    !parcelPattern.test(id) ||
    p.PIN !== id ||
    p.GISPIN !== id ||
    p.ParcelNumber !== id.replace(/-/g, '') ||
    p.OwnerID !== id.replace(/[-.]/g, '') ||
    clean(p.ParcelNumber2)
  )
    throw Error('Conflicting Wilson parcel')
  // CityCode and CityCodeDesc are district data. The ZIP belongs to the taxpayer.
  const site = street(p.PhysicalStreetAddress, null, null, p.PhysLcUnitNumber)
  if (
    clean(p.PhysLcStreetNumber) + clean(p.PhysLcStrNumberSuffix) !== site.street_number ||
    clean(p.PhysLcStreetName) !== site.street_name
  )
    throw Error('Conflicting physical location')
  for (const [v, k] of [
    [p.PhysLcStrDirection, 'street_pre_directional_text'],
    [p.PhysLcDirSuffix, 'street_post_directional_text'],
    [p.PhysLcStrType, 'street_suffix_type'],
  ])
    if (clean(v) && clean(v) !== clean(site[k])) throw Error('Conflicting street component')
  return { p, site }
}
function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !parcelPattern.test(input.parcel_id)
  )
    throw Error('Expected only a formatted Wilson parcel_id string')
  return input.parcel_id
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: ['*'],
      f: ['json'],
      returnGeometry: ['true'],
      outSR: ['4326'],
    },
  })
  if (response.status !== 200) throw Error('Wilson GIS HTTP ' + response.status)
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
