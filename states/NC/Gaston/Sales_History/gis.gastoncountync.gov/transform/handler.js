const stateLayer =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const stateWhere = (id) => "cntyname='Gaston' AND parno='" + id + "'"
// A lagging OneMap snapshot sometimes retains a deed preceding the county's
// latest transfer. Require the PIN, county number and complete situs to agree.
function priorTransfer(data, p) {
  const a = data.features?.[0]?.attributes
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a.parno !== p.PIN ||
    a.altparno !== p.AKPAR ||
    clean(a.siteadd) !== clean(p.PHYSSTRADD) ||
    clean(a.sunit)
  )
    throw Error('OneMap parcel or situs mismatch')
  if (!a.saledate) return null
  const ref = /^Deed Book\/Page (\d+)\/(\d+)$/i.exec(a.sourceref)
  const date = new Date(a.saledate).toISOString().slice(0, 10)
  if (!ref || !p.SALEDATE) return null
  const latest = new Date(p.SALEDATE).toISOString().slice(0, 10)
  if (+ref[1] === +p.DEED_BOOK && +ref[2] === +p.DEED_PAGE) {
    if (date !== latest) throw Error('Conflicting dates on one deed')
    return null
  }
  if (date >= latest) throw Error('Ambiguous transfer order')
  return { date, book: ref[1], page: ref[2] }
}
const endpoint =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query'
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
}
function address(street, city, state, zip, unit = '') {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    !city ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw Error('Ambiguous or incomplete address')
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: clean(unit).replace(/^#/, '') || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function readParcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one unambiguous Gaston parcel')
  const p = data.features[0].attributes
  if (
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    !p.AKPAR ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw Error('Parcel or situs conflict')
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  const id = /^PIN='([0-9-]+)'$/.exec(request.multiValueQueryString?.where?.[0])?.[1]
  if (
    request.url !== endpoint ||
    !id ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Unexpected Gaston parcel request')
  const { p, situs } = readParcel(JSON.parse(await readCapture('parcel')), id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type, source = 'source_http_request') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', situs)
  const legal = clean(p.LEGDESC_1)
  const lots = /^(.*?)\s+(?:BLK (\S+) )?L (\S+)\s/.exec(legal)
  const manufactured = /MANUFACTURED/i.test(p.DESC1_DESC)
  const residential = p.property_use === 'RES' || manufactured
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: manufactured ? 'ManufacturedHome' : p.YEARBLT > 0 ? 'Building' : 'LandParcel',
  }
  if (p.VacantImpro === 'Improved') property.build_status = 'Improved'
  if (residential) property.property_usage_type = 'Residential'
  if (manufactured)
    property.structure_form = /MULT/i.test(p.DESC1_DESC)
      ? 'ManufacturedHousingMultiWide'
      : 'ManufacturedHousing'
  if (p.YEARBLT > 0) property.property_structure_built_year = p.YEARBLT
  if (lots?.[1] && lots[1] !== '.') property.subdivision = lots[1]
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    latitude: p.Latitude,
    longitude: p.Longitude,
    block: lots?.[2] || null,
    lot: lots?.[3] || null,
    range: null,
    section: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Gaston County CAMA parcel record',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  if (!p.SALEDATE) throw Error('No recorded transfer')
  const date = new Date(p.SALEDATE).toISOString().slice(0, 10)
  if (
    date !==
    [p.SALE_YEAR, String(p.SALE_MTH).padStart(2, '0'), String(p.SALE_DAY).padStart(2, '0')].join(
      '-',
    )
  )
    throw Error('Inconsistent transfer dates')
  const sale = { ownership_transfer_date: date }
  // Zero commonly represents unavailable consideration on the CAMA roll.
  if (p.SALESAMT > 0) sale.purchase_price_amount = p.SALESAMT
  await put('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
  const source = input.captures.captures.find((c) => c.name === 'onemap')?.request
  if (source?.url !== stateLayer || source.multiValueQueryString?.where?.[0] !== stateWhere(id))
    throw Error('Wrong OneMap seed')
  const earlier = priorTransfer(JSON.parse(await readCapture('onemap')), p)
  const stateSource = 'source_http_request_onemap'
  await writeJson(stateSource, source)
  await link('property_has_source_http_request', 'property', stateSource)
  if (earlier) {
    await put(
      'sales_history',
      { ownership_transfer_date: earlier.date },
      'sales_history_prior',
      stateSource,
    )
    // Only the latest sale can link directly to the property. The earlier
    // transfer and property both link to the same OneMap request.
  }
}
