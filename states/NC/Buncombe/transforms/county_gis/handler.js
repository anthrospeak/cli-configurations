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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const { centroid, attributes, geometry } = data.features[0]
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    Math.abs(centroid.x) > 180 ||
    Math.abs(centroid.y) > 90 ||
    !geometry?.rings?.length
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
async function output({ input, writeJson, writeRelationship }, primary) {
  const requests = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (n) => 'source_http_request_' + n
  for (const { name, request } of input.captures.captures) {
    if (!input.capture_documents[name] || requests[name] || request.method !== 'GET')
      throw Error('Invalid or duplicate source capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  return { link, requests, put, key }
}
async function ownership(names, put, link) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let seq = 0
  for (const name of new Set(names.map(clean))) {
    if (!name || missing.test(name)) continue
    if (/\b(?:INC|LLC|LP|LLP|CORP|ASSOCIATION|COMPANY|LTD)\.?$/.test(name)) {
      const id = await put('company', { name, sunbiz_document_number: null }, 'company_' + ++seq)
      await link('company_has_property', id, 'property')
      continue
    }
    if (
      /\b(?:ET AL|ESTATE|TRUST|TRUSTEE|HEIRS|AND|LLC|INC|ASSOC|CO|BANK|COUNTY|CHURCH|CITY|FAMILY|HOLDINGS|PROPERTIES)\b/.test(
        name,
      )
    )
      continue
    const parts = name.split(' ')
    const suffixes = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
    const suffix = suffixes[parts[parts.length - 1].replace(/\.$/, '')] || null
    if (suffix) parts.pop()
    if (parts.length < 2 || parts.length > 4 || parts.some((x) => !/^[A-Z][A-Z'-]*$/.test(x))) continue
    const [last, first, ...middle] = parts
    const id = await put(
      'person',
      {
        first_name: title(first),
        last_name: title(last),
        middle_name: middle.length ? title(middle.join(' ')) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: suffix,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + ++seq,
    )
    await link('person_has_property', id, 'property')
  }
}
async function mapPreparedRecord(helpers) {
  const { input, readCapture } = helpers
  const { put, link, requests } = await output(helpers, 'parcel')
  const q = requests.parcel?.multiValueQueryString
  const id = extract(q?.where?.[0])
  if (
    Object.keys(requests).length !== 1 ||
    requests.parcel?.url !== endpoint ||
    !validPin(id) ||
    q.where.length !== 1 ||
    q.where[0] !== where(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site, property, location } = parcel(data, id)
  await put('normalized_address', site)
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const point = data.features[0].centroid
  await put('location', {
    latitude: point.y,
    longitude: point.x,
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
    ...location,
  })
  await link('property_has_location', 'property', 'location')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry.rings
  // A single polygon cannot express holes or multiple boundaries.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring.some(
        ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
      ) ||
      ring[0][0] !== ring[ring.length - 1][0] ||
      ring[0][1] !== ring[ring.length - 1][1]
    )
      throw invalidSourceRecord;
    await put('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.Acreage
  const sqft = null
  if (acres > 0 || sqft > 0) {
    await put('lot', {
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? sqft : null,
      lot_type:
        acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  await ownership(clean(p.Owner).split(';'), put, link)
  const sale = transfer(p)
  if (sale) {
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    const deed = { book: p.DeedBook, page: p.DeedPage }
    if (p.Instrument === 'QCD') deed.deed_type = 'Quitclaim Deed'
    await put('deed', deed)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  const tax = assessment(p)
  if (tax) {
    await put('tax', tax)
    await link('property_has_tax', 'property', 'tax')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
