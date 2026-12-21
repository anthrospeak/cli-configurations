const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const validPin = (id) => typeof id === 'string' && /^(?!0{15})\d{10}(?:\d{5}|C[A-Z0-9]{4})$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Knls Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$|99999$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw Error('Incomplete or conflicting Buncombe situs')
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function single(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one complete WGS84 parcel')
  const { centroid, attributes, geometry } = data.features[0]
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    Math.abs(centroid.x) > 180 ||
    Math.abs(centroid.y) > 90 ||
    !geometry?.rings?.length
  )
    throw Error('Missing parcel geometry or centroid')
  return attributes
}
function iso(text) {
  const d = /^(\d{4})(\d\d)(\d\d)$/.exec(text)
  if (!d || d[1] < '1901' || d[1] > '2099') return null
  const s = d.slice(1).join('-')
  return Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : null
}
const endpoint = 'https://gis.buncombenc.gov/arcgis/rest/services/opendata/FeatureServer/1/query'
const where = (id) => "PIN='" + id + "'"
const extract = (s) => /^PIN='(\d{10}(?:\d{5}|C[A-Z0-9]{4}))'$/.exec(s)?.[1]
function parcel(data, id) {
  const p = single(data)
  const unit = clean(p.CondoUnit),
    suffix = clean(p.NumberSuffix)
  if (
    !validPin(id) ||
    p.PIN !== id ||
    p.County !== 'BUN' ||
    !clean(p.StreetName) ||
    !clean(p.StreetType) ||
    !/^\d+$/.test(p.HouseNumber) ||
    clean(p.CondoBuilding) ||
    (id[10] === 'C' && !unit) ||
    (unit && suffix && suffix !== unit) ||
    (!unit && !/^[A-Z]?$/.test(suffix))
  )
    throw Error('Conflicting parcel or incomplete physical address')
  // Address, CityName, State and Zipcode are owner mail. City is a district code.
  const street = [
    p.HouseNumber + (unit ? '' : suffix),
    p.StreetPrefix,
    p.StreetName,
    p.StreetType,
    p.StreetPostDirection,
  ]
    .filter(Boolean)
    .join(' ')
  const site = address(street, null, null, p.CondoUnit)
  if (
    clean(p.StreetName) !== site.street_name ||
    clean(p.StreetPrefix) !== clean(site.street_pre_directional_text) ||
    clean(p.StreetPostDirection) !== clean(site.street_post_directional_text)
  )
    throw Error('Ambiguous street components')
  const property = {
    parcel_identifier: p.PIN,
    property_legal_description_text: null,
    property_type: site.unit_identifier ? 'Unit' : Number(p.BuildingValue) > 0 ? 'Building' : 'LandParcel',
  }
  if (p.Improved === 'Y') property.build_status = 'Improved'
  if (clean(p.SubName)) property.subdivision = clean(p.SubName)
  const location = {
    lot: clean(p.SubLot) || null,
    block: clean(p.SubBlock) || null,
    township: clean(p.Township) || null,
  }
  return { p, site, property, location }
}
function transfer(p) {
  const date = iso(p.DeedDate)
  if (
    !date ||
    ![p.DeedBook, p.DeedPage].every((x) => typeof x === 'string' && /^\d+$/.test(x) && Number(x) > 0)
  )
    return null
  // This view reports a deed amount without a parcel allocation or count.
  // Do not derive a parcel price from consideration or revenue stamps.
  return { ownership_transfer_date: date }
}
function assessment(p) {
  // TaxYear labels the roll independently of the last geometry update.
  // Require a four-digit date in the record supporting its century.
  const dates = [iso(p.UpdateDate), iso(p.DeedDate)].filter(Boolean)
  if (!/^\d\d$/.test(p.TaxYear) || !dates.length) return null
  const recent = Math.max(...dates.map((d) => Number(d.slice(0, 4))))
  const year = Math.floor(recent / 100) * 100 + Number(p.TaxYear)
  if (Math.abs(year - recent) > 1) return null
  const tax = {
    tax_year: year,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: null,
  }
  let values = 0
  for (const [key, name] of Object.entries({
    BuildingValue: 'property_building_amount',
    LandValue: 'property_land_amount',
    TotalMarketValue: 'property_market_value_amount',
    AppraisedValue: 'property_assessed_value_amount',
    TaxValue: 'property_taxable_value_amount',
  })) {
    if (!clean(p[key])) continue
    if (!/^\d{1,12}$/.test(p[key])) throw Error('Invalid parcel valuation')
    tax[name] = Number(p[key])
    values++
  }
  return values ? tax : null
}
function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Array.isArray(input) ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !validPin(input.parcel_id)
  )
    throw Error('Expected only a 15-character Buncombe parcel_id')
  return input.parcel_id
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where(id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Parcel layer HTTP ' + response.status)
  const { p } = parcel(response.json(), id)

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
