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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  for (const ring of rings)
    if (
      ring.length < 4 ||
      !ring.every(validPoint) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (p.PIN !== id || !Number.isSafeInteger(p.TAXRECORD) || p.TAXRECORD <= 0)
    throw invalidSourceRecord;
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
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const q = caps.find((c) => c.name === 'record')?.request.multiValueQueryString
  const id = /^PIN='([1-9]\d{11})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    !valid.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const req = caps.find((c) => c.name === name)?.request
    const actual = req?.multiValueQueryString
    if (
      used.has(name) ||
      req?.method !== 'GET' ||
      req.url !== endpoint ||
      Object.keys(actual || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Unexpected capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, req)
    return JSON.parse(await readCapture(name))
  })
  if (used.size !== caps.length) throw Error('Extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  const cite = (type, key, source) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  async function put(type, data, key = type) {
    await writeJson(key, data)
    await cite(type, key, 'record')
    return key
  }
  const { site, property, location } = record
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (location) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('parcel', { parcel_identifier: property.parcel_identifier })
  await link('property_has_parcel', 'property', 'parcel')
  if (record.rings?.length === 1) {
    await put('geometry', {
      polygon: record.rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const { acres, sqft } = record
  if (acres > 0 || sqft > 0) {
    await put('lot', {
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
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? Math.round(sqft) : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (record.sale) {
    await put('sales_history', record.sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (record.proof) await cite('sales_history', 'sales_history', record.proof)
    if (record.deed) {
      await put('deed', record.deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  // Stanly prints owner lines in surname-first order. Leave trusts and ambiguous composites in the capture.
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let index = 0
  for (const name of new Set(record.owners.map(clean))) {
    if (
      !name ||
      missing.test(name) ||
      /\b(?:TRUST|TRUSTEE|HEIRS|ESTATE|ET AL|C\/O|WIFE|HUSBAND|JR|SR|II|III|IV)\b/.test(name)
    )
      continue
    if (/^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD|LLP|LP|CO|COMPANY|ASSOCIATION)\.?$/.test(name)) {
      const key = await put('company', { name, sunbiz_document_number: null }, 'company_' + ++index)
      await link('company_has_property', key, 'property')
      continue
    }
    const m = /^([A-Z'-]{2,}),? ([A-Z'-]{2,})(?: ([A-Z'-]+))?$/.exec(name)
    if (
      !m ||
      /\b(?:DEPARTMENT|COMPANY|ENTERPRISES|HOLDINGS|PROPERTIES|BANK|CHURCH|FARMS|GROUP|COUNTY|STATE|CITY|INVESTMENTS|REALTY|ASSOCIATES|PARTNERSHIP|TOWN|OF|FAMILY|LLC|INC|CORP)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + ++index,
    )
    await link('person_has_property', key, 'property')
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
