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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const site = address(p.siteadd)
  if (clean(p.sunit)) {
    const unit = unitId(p.sunit)
    if (site.unit_identifier && site.unit_identifier !== unit) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  if (date) {
    result.sale = { ownership_transfer_date: date }
    const m = /^DEED BOOK\/PAGE (\d+)\s*\/\s*(\d+)$/.exec(clean(p.sourceref))
    if (m && Number(m[1]) && Number(m[2])) result.deed = { book: m[1], page: m[2] }
  }

  return result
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
  const id = /^stcntyfips='37167' AND parno='([1-9]\d{11})'$/.exec(q?.where?.[0])?.[1]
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
