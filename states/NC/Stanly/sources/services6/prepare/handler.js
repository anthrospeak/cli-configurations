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
// Only the count for this deed in the same layer is requested. No other parcel rows are retrieved.
async function transfer(a, read, index) {
  const date = iso(a.DateSold)
  if (!date) return {}
  const sale = { ownership_transfer_date: date },
    result = { sale }
  if ([a.DeedBook, a.DeedPage].every((v) => Number.isSafeInteger(v) && v > 0)) {
    result.deed = { book: String(a.DeedBook), page: String(a.DeedPage) }
    if (
      Number.isSafeInteger(a.SaleAmount) &&
      a.SaleAmount > 0 &&
      !/\b(?:MULTI|MULTIPLE|PARCELS|TRACTS)\b/.test(clean(a.DeedName || a.LegalDesc1))
    ) {
      result.proof = 'deed' + index
      const refs = await read(result.proof, {
        where: ['DeedBook=' + a.DeedBook + ' AND DeedPage=' + a.DeedPage],
        returnCountOnly: ['true'],
        f: ['json'],
      })
      if (
        refs.error ||
        refs.exceededTransferLimit ||
        !Number.isSafeInteger(refs.count) ||
        refs.count < 1
      )
        throw Error('Missing deed references')
      if (refs.count === 1) sale.purchase_price_amount = a.SaleAmount
    }
  }
  return result
}
function building(p, identifier) {
  const built = p.YearBuilt
  if (clean(p.Description1) === 'VACANT' && !built && !p.FinishedArea)
    return {
      parcel_identifier: identifier,
      property_type: 'LandParcel',
      property_legal_description_text: clean(p.LegalDesc1) || null,
    }
  if (!Number.isInteger(built) || built < 1600 || built >= 2100)
    throw Error('No unambiguous building year')
  const property = {
    parcel_identifier: identifier,
    property_type: 'Building',
    build_status: 'Improved',
    property_structure_built_year: built,
    property_legal_description_text: clean(p.LegalDesc1) || null,
  }
  const use = {
    DWELLING: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.Description1)]
  if (use) property.property_usage_type = use
  if (Number.isInteger(p.FinishedArea) && p.FinishedArea >= 10)
    property.livable_floor_area = String(p.FinishedArea)
  return property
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
  'https://services6.arcgis.com/w1igg0Q14weqYXUh/arcgis/rest/services/parcel_records_base_2/FeatureServer/3/query'
const valid = /^[1-9]\d{11}$/
async function load(id, read) {
  const data = await read('record', {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  })
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Stanly PIN')
  const p = data.features[0].attributes
  if (p.PIN !== id || !Number.isSafeInteger(p.TAXRECORD) || p.TAXRECORD <= 0)
    throw Error('Conflicting parcel')
  const site = address(p.PhyStreetAddr)
  const legal = clean(p.LegalDesc1)
  if (/^HSE \d/.test(legal) && legal.slice(4) !== clean(p.PhyStreetAddr))
    throw Error('Conflicting house description')
  if (
    legal.startsWith('VAC ') &&
    legal.slice(4) !== clean(p.PhyStreetAddr).replace(/^\S+ /, '') &&
    legal.slice(4) !== clean(p.PhyStreetAddr)
  )
    throw Error('Conflicting vacant site')
  const property = building(p, p.PIN)
  return {
    site,
    property,
    ...geo(data, clean(p.TownshipDesc) || null),
    owners: [p.Name1, p.Name2, p.Name3],
    acres: p.DeedAcres > 0 ? p.DeedAcres : p.ACRES,
    sqft: p.Shape__Area,
    ...(await transfer(p, read, 1)),
  }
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
