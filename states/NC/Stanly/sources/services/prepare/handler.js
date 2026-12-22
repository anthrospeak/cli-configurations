const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR|UNADDRESSED|UNAVAILABLE|TBA)\b/
function unitId(value) {
  const unit = clean(value).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || missing.test(unit))
    throw Error('Invalid situs unit')
  return unit
}
function address(raw) {
  const line = clean(raw)
  if (typeof raw !== 'string' || missing.test(line) || /[\r\n]/.test(raw))
    throw Error('Missing or ambiguous property address')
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
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    (/\b(?:UNIT|APT|SUITE|STE|BOX|LOT|BLDG|\d+)\b/.test(name) && !/^NC \d+$/.test(name))
  )
    throw Error('Expected a single numbered situs')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Stanly',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit ? unitId(unit[1]) : null,
    route_number: null,
  }
}
function iso(value) {
  if (
    !Number.isSafeInteger(value) ||
    value === 0 ||
    value === 18991230 ||
    value === 19000101 ||
    value <= Date.UTC(1900, 0, 1, 23) ||
    value >= Date.UTC(2100, 0, 1)
  )
    return null
  return new Date(value).toISOString().slice(0, 10)
}
function geo(data, township) {
  const feature = data.features[0],
    point = feature.centroid,
    rings = feature.geometry?.rings
  const validPoint = ([x, y]) =>
    Number.isFinite(x) && Number.isFinite(y) && x > -81 && x < -79 && y > 35 && y < 36
  if (
    data.spatialReference?.wkid !== 4326 ||
    !point ||
    !validPoint([point.x, point.y]) ||
    !rings?.length
  )
    throw Error('Missing Stanly parcel geometry')
  for (const ring of rings)
    if (
      ring.length < 4 ||
      !ring.every(validPoint) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw Error('Invalid parcel ring')
  return {
    location: {
      latitude: point.y,
      longitude: point.x,
      township,
      range: null,
      section: null,
      block: null,
      lot: null,
    },
    rings,
  }
}
const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const valid = /^[1-9]\d{11}$/
async function load(id, read) {
  const data = await read('record', {
    where: ["stcntyfips='37167' AND parno='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  })
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel')
  const p = data.features[0].attributes
  if (
    p.parno !== id ||
    p.stcntyfips !== '37167' ||
    p.nparno !== '37167_' + id ||
    p.cntyname !== 'Stanly' ||
    p.cntyfips !== '167' ||
    p.stfips !== '37' ||
    p.sstate !== 'NC' ||
    p.stname !== 'NC' ||
    !['Y', 'N'].includes(p.struct)
  )
    throw Error('Conflicting OneMap parcel')
  const site = address(p.siteadd)
  if (clean(p.sunit)) {
    const unit = unitId(p.sunit)
    if (site.unit_identifier && site.unit_identifier !== unit) throw Error('Conflicting unit')
    site.unit_identifier = unit
  }
  for (const [value, expected] of [
    [p.saddno, site.street_number],
    [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name],
    [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
    [p.saddstr, clean(p.siteadd).replace(/^\S+ /, '')],
  ]) {
    if (clean(value) && clean(value) !== clean(expected)) throw Error('Conflicting situs fields')
  }
  const city = clean(p.scity),
    zip = clean(p.szip)
  if (
    (city && (!/^[A-Z][A-Z '-]+$/.test(city) || missing.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    throw Error('Invalid site city or ZIP')
  site.city_name = city || null
  site.postal_code = zip.slice(0, 5) || null
  site.plus_four_postal_code = zip.replace('-', '').slice(5) || null
  const property = {
    parcel_identifier: p.parno,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legdecfull) || null,
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (p.structyear > 0) {
    if (
      p.struct !== 'Y' ||
      !Number.isInteger(p.structyear) ||
      p.structyear < 1600 ||
      p.structyear >= 2100
    )
      throw Error('Invalid structure year')
    property.property_structure_built_year = p.structyear
  }
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  const use = {
    DWELLING: 'Residential',
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.parusedesc)]
  if (use) property.property_usage_type = use
  const result = {
    site,
    property,
    ...geo(data, null),
    owners: [p.ownname, p.ownname2],
    acres: p.recareano > 0 ? Math.round(p.recareano * 100000) / 100000 : p.gisacres,
    sqft: p.Shape__Area,
  }
  const date = iso(p.saledate)
  const txt = clean(p.saledatetx)
  if (
    txt &&
    (!date || (txt !== date && txt !== date.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$2/$3/$1')))
  )
    throw Error('Conflicting last sale dates')
  if (date) {
    result.sale = { ownership_transfer_date: date }
    const m = /^DEED BOOK\/PAGE (\d+)\s*\/\s*(\d+)$/.exec(clean(p.sourceref))
    if (m && Number(m[1]) && Number(m[2])) result.deed = { book: m[1], page: m[2] }
  }

  return result
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !valid.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id as a Stanly parcel identifier string')
  await load(input.parcel_id, async (name, query) => {
    const response = await tools.http.request({
      url: endpoint,
      method: 'GET',
      multiValueQueryString: query,
    })
    if (response.status !== 200) throw Error('Stanly record HTTP ' + response.status)
    await tools.capture.save(name, response)
    return response.json()
  })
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
