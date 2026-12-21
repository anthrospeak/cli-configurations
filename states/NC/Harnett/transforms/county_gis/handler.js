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
const endpoint = 'https://gis.harnett.org/arcgis/rest/services/Tax/Parcels/MapServer/0/query'
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Harnett parcel',
  )
  const a = data.features[0].attributes
  check(
    valid(id) &&
      a.PIN === id &&
      /^\d[\d A-Z]+$/.test(a.PID) &&
      /\bHarnett - /.test(a.In_County) &&
      Number.isInteger(a.BuildingCount) &&
      a.BuildingCount >= 0,
    'Wrong PIN, jurisdiction or building count',
  )
  const addr = address(
    ...[
      a.HouseNumber,
      a.StreetDirection,
      a.StreetName,
      a.StreetType,
      a.StreetSuffix,
      a.UnitNumber,
      a.ParCity,
      a.ParZipCode,
      a.PhysicalAddress,
    ].map(clean),
  )
  check(
    clean(a.ParAddress) === clean(a.PhysicalAddress).replace(/, /g, ' '),
    'Inconsistent physical address',
  )
  check(
    Number.isFinite(a.Latitude) &&
      a.Latitude > 34 &&
      a.Latitude < 36 &&
      Number.isFinite(a.Longitude) &&
      a.Longitude > -80 &&
      a.Longitude < -78,
    'Invalid parcel location',
  )
  const property = {
    parcel_identifier: id,
    property_type: a.BuildingCount ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(a.PropertyDescription) || null,
  }
  if (a.BuildingCount) property.build_status = 'Improved'
  if (a.ActualYearBuilt) {
    check(
      a.BuildingCount &&
        Number.isInteger(a.ActualYearBuilt) &&
        a.ActualYearBuilt >= 1600 &&
        a.ActualYearBuilt < 2100,
      'Invalid construction year',
    )
    property.property_structure_built_year = a.ActualYearBuilt
  }
  const use = {
    'Single Family': 'Residential',
    Commercial: 'Commercial',
    Industrial: 'Industrial',
    Agricultural: 'Agricultural',
  }[a.ParcelType]
  if (use) property.property_usage_type = use
  if (clean(a.Zoning) && !bad.test(clean(a.Zoning)))
    property.zoning = clean(a.Zoning).replace(/ - [\d.]+ ACRES \(100\.0%\)$/, '')
  if (
    clean(a.Development_Name) &&
    !bad.test(clean(a.Development_Name)) &&
    /^(MAJOR|MINOR|SUBDIVISION)$/i.test(a.Development_Type)
  )
    property.subdivision = clean(a.Development_Name)
  const location = {
    latitude: a.Latitude,
    longitude: a.Longitude,
    township: clean(a.Township) || null,
    lot: /^(?:L|LOT)#([A-Z0-9-]+)\b/.exec(property.property_legal_description_text)?.[1] || null,
    block: null,
    section: null,
    range: null,
  }
  return { a, addr, property, location }
}
function transfer(a) {
  if (
    !Number.isSafeInteger(a.DeedDate) ||
    a.DeedDate <= Date.UTC(1900, 0, 1) ||
    a.DeedDate === 0 ||
    a.DeedDate >= Date.UTC(2100, 0, 1) ||
    !a.SaleMonth ||
    !a.SaleYear
  )
    return
  const date = new Date(a.DeedDate)
  check(
    date.getUTCFullYear() === a.SaleYear && date.getUTCMonth() + 1 === a.SaleMonth,
    'Deed and sale dates conflict',
  )
  const sale = { ownership_transfer_date: date.toISOString().slice(0, 10) }
  // Only qualified single improved transfers with a parcel price and no bulk indicators.
  if (
    a.SalePrice > 0 &&
    Number.isFinite(a.SalePrice) &&
    a.QualifiedCode === 'Q' &&
    a.SaleVacantOrImproved === 'I' &&
    a.TransferOrSplit === 'T' &&
    a.BuildingCount === 1 &&
    /^(?:L|LT|LOT)#\w+ /.test(clean(a.PropertyDescription)) &&
    /^\d+$/.test(a.DeedInstrumentNumber) &&
    !/(?:[&+]|\bAND\b)/.test(clean(a.PropertyDescription)) &&
    !/[&+]|\b(?:MULTI|MULTIPLE|PARCELS|LOTS|TRACTS|BULK|COMBINED|VARIOUS|ASSEMBLAGE|GROUP|PACKAGE|PORTFOLIO|BUNDLE|TOGETHER)\b/.test(
      clean(a.PropertyDescription) + ' ' + clean(a.ParcelCardNotes),
    )
  )
    sale.purchase_price_amount = a.SalePrice
  return sale
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source.replace(/-/g, '_')
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !valid(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

async function mapPreparedRecord(helpers) {
  const { caps, link, put, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
  verify(id)
  check(
    caps[0].name === 'parcel' &&
      req.method === 'GET' &&
      req.url === endpoint &&
      Object.keys(q).length === Object.keys(query(id)).length &&
      Object.entries(query(id)).every(([k, v]) => q[k]?.length === 1 && q[k][0] === v[0]),
    'Wrong GIS request',
  )
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { a, addr, property, location } = parcel(data, id)
  if (a.BuildingCount === 1 && a.ParcelType === 'Single Family' && a.TotalAcutalAreaHeated >= 10)
    property.area_under_air = String(a.TotalAcutalAreaHeated)
  await put('property', property)
  await put('normalized_address', addr)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  const sale = transfer(a)
  if (sale) {
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  check(data.spatialReference?.wkid === 4326 && rings?.length, 'Missing WGS84 boundary')
  if (rings.length === 1) {
    const ring = rings[0]
    check(
      ring.length >= 4 &&
        ring.every(
          ([x, y]) => Number.isFinite(x) && x > -80 && x < -78 && Number.isFinite(y) && y > 34 && y < 36,
        ) &&
        JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)),
      'Invalid parcel ring',
    )
    await put('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = a.LegalLandType === 'AC' && a.LegalLandUnits > 0 ? a.LegalLandUnits : null
  if (acres || a['Shape.STArea()'] > 0) {
    await put('lot', {
      ...{
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      lot_size_acre: acres,
      lot_area_sqft: a['Shape.STArea()'] > 0 ? Math.round(a['Shape.STArea()']) : null,
      lot_type: acres
        ? acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
        : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (sale) {
    const deed = {}
    if (/^\d+$/.test(a.DeedBook) && +a.DeedBook && /^\d+$/.test(a.DeedPage) && +a.DeedPage) {
      deed.book = a.DeedBook
      deed.page = a.DeedPage
    }
    if (typeof a.DeedInstrumentNumber === 'string' && /^(?!0+$)\d+$/.test(a.DeedInstrumentNumber))
      deed.instrument_number = a.DeedInstrumentNumber
    if (a.InstrumentType === 'WD') deed.deed_type = 'Warranty Deed'
    if (a.InstrumentType === 'SW') deed.deed_type = 'Special Warranty Deed'
    if (deed.book || deed.instrument_number) {
      await put('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  // Total room counts do not establish finish, full/half bath type or an individual layout.
  for (const [index, name] of [...new Set([a.Owner1, a.Owner2].map(clean))].entries()) {
    if (!name || bad.test(name) || /\b(?:ESTATE|TRUST|ETAL|HEIRS|TRUSTEE|ET UX)\b/.test(name)) continue
    let role, entity
    if (/\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)\.?$/.test(name)) {
      role = 'company'
      entity = { name, sunbiz_document_number: null }
    } else {
      const parts = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
      if (
        !parts ||
        /\b(?:JR|SR|III?|IV|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES|FARMS|CHURCH|ENTERPRISES|GROUP|INVESTMENTS|BANK|PARTNERSHIP)\b/.test(
          name,
        )
      )
        continue
      const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
      role = 'person'
      entity = {
        last_name: title(parts[1]),
        first_name: title(parts[2]),
        middle_name: title(parts[3]),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const owner = await put(role, entity, 'parcel', role + '_' + index)
    await link(role + '_has_property', owner, 'property')
  }

  finish()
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
