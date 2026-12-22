const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
function query(id) {
  return {
    where: ["stcntyfips='37085' AND parno='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Harnett parcel',
  )
  const { attributes: p, centroid: c } = data.features[0]
  check(
    p.stcntyfips === '37085' &&
      p.stfips === '37' &&
      p.cntyfips === '085' &&
      p.cntyname === 'Harnett' &&
      p.sstate === 'NC' &&
      p.parno === id &&
      p.nparno === '37085_' + id,
    'Wrong Harnett PIN',
  )
  const city = clean(p.scity),
    line = clean(p.siteadd),
    zip = clean(p.szip)
  check(city && line.endsWith(' ' + city), 'Site city conflict')
  const street = line.slice(0, -city.length - 1)
  const m = /^(\d+[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |LOT |# ?)([A-Z0-9-]+))?$/.exec(street)
  check(m, 'Missing numbered situs')
  const pieces = m[2].split(' '),
    pre = dir.test(pieces[0]) ? pieces.shift() : '',
    post = dir.test(pieces.at(-1)) ? pieces.pop() : ''
  const type = pieces.pop(),
    name = pieces.join(' '),
    unit = clean(p.sunit) || m[3] || ''
  check(!m[3] || m[3] === unit, 'Unit conflict')
  for (const [raw, want] of [
    [p.saddno, m[1]],
    [p.saddpref, pre],
    [p.saddstr, name],
    [p.saddsttyp, type],
    [p.saddstsuf, post],
    [p.saddstname, m[2]],
  ]) {
    check(!clean(raw) || clean(raw) === want, 'Dedicated street conflict')
  }
  const addr = address(m[1], pre, name, type, post, unit, city, zip, line + (zip ? ' NC ' + zip : ''))
  check(
    Number.isFinite(c?.x) && c.x > -80 && c.x < -78 && Number.isFinite(c.y) && c.y > 34 && c.y < 36,
    'Invalid WGS84 centroid',
  )
  const property = {
    parcel_identifier: id,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legdecfull) || null,
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (p.structyear) {
    check(
      p.struct === 'Y' && Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100,
      'Conflicting structure year',
    )
    property.property_structure_built_year = p.structyear
  }
  if (clean(p.subdivisio) && !bad.test(clean(p.subdivisio))) property.subdivision = clean(p.subdivisio)
  if (p.parusedsc2 === 'Single Family') property.property_usage_type = 'Residential'
  if (p.parusedsc2 === 'Commercial') property.property_usage_type = 'Commercial'
  const location = {
    longitude: c.x,
    latitude: c.y,
    lot: /^(?:L|LOT|LT)#([A-Z0-9-]+)\b/.exec(property.property_legal_description_text)?.[1] || null,
    block: null,
    range: null,
    township: null,
    section: null,
  }
  return { a: p, addr, property, location }
}
async function acquireParcel({ input, params, tools }) {
  const pin = select(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(pin),
  })
  check(response.status === 200, 'Parcel HTTP ' + response.status)
  parcel(response.json(), pin)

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
