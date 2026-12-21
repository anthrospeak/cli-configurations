const url =
  'https://services1.arcgis.com/AaPyNbrJpNGryRqh/arcgis/rest/services/WeeklyUpdate_WinGapParcels/FeatureServer/0/query'
const clean = (x) => x?.trim().replace(/\s+/g, ' ') || null
function parcelId(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return id
}
function record(body, id) {
  if (
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length !== 1
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = body.features[0]
  if (a.ParcelNumber !== parcelId(id) || a.PID !== id)
    throw invalidSourceRecord;
  const name = clean(a.StreetName),
    direction = clean(a.StreetDirection),
    unit = clean(a.Unit),
    suffix = clean(a.StreetType)
  if (
    !Number.isSafeInteger(a.HouseNumber) ||
    a.HouseNumber <= 0 ||
    /^(?:99999|999999)$/.test(String(a.HouseNumber)) ||
    !name ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|TBD|NONE|NULL|NA|UNASSIGNED|UNNAMED|REDACTED|VACANT|EXEMPT|WITHHELD|NO ADDRESS|PO BOX|P O BOX|APT|UNIT|STE|N|E|S|W|NE|SE|SW|NW)\b/.test(
      name,
    ) ||
    (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (unit &&
      (!/^[A-Z0-9-]+$/.test(unit) ||
        /^(?:0+|TBD|UNK|NONE|NULL|NA|-+)$/.test(unit))) ||
    (suffix && !/^[A-Z]{2,6}$/.test(suffix))
  )
    throw invalidSourceRecord;
  if (
    body.spatialReference?.wkid !== 4326 ||
    body.geometryType !== 'esriGeometryPolygon' ||
    !geometry?.rings?.length
  )
    throw invalidSourceRecord;
  for (const ring of geometry.rings) {
    if (
      ring.length < 4 ||
      ring.some(([x, y]) => !(x > -86 && x < -84 && y > 33 && y < 34)) ||
      ring[0].join() !== ring[ring.length - 1].join()
    )
      throw invalidSourceRecord;
  }
  return {
    a,
    rings: geometry.rings,
    address: {
      country_code: 'US',
      state_code: 'GA',
      county_name: 'Coweta',
      // City and Zip belong to the owner's mailing address.
      city_name: null,
      postal_code: null,
      plus_four_postal_code: null,
      street_number: String(a.HouseNumber),
      street_name: name,
      street_pre_directional_text: direction,
      street_post_directional_text: null,
      street_suffix_type: suffix
        ? suffix[0] + suffix.slice(1).toLowerCase()
        : null,
      unit_identifier: unit,
      route_number: null,
    },
  }
}
// WinGap uses surname-first for the first owner. Only split additional
// owners where their surname is explicit. Leave ambiguous strings intact in evidence.
function owners(a) {
  const name = clean(a.OwnerName)
  if (
    !name ||
    /REDACTED|WITHHELD|UNKNOWN|CONFIDENTIAL|ESTATE|ET AL|ET UX|HEIRS|TRUSTEE|C\/O/.test(
      name,
    )
  )
    return []
  if (/\b(?:LLC|L L C|INC|CORP|LP|LTD|COMPANY|TRUST)\.?$/.test(name))
    return [{ type: 'company', data: { name, sunbiz_document_number: null } }]
  if (
    clean(a.AdditionalOwnerInfo) ||
    /\b(?:FAMILY|PROPERTIES|HOMES|CHURCH|SCHOOL|BANK|COUNTY|CITY|STATE|GROUP|ASSOCIATION|PARTNERS|TRUST|HOLDINGS|INVESTMENTS|ENTERPRISES|BUILDERS|DEVELOPMENT|INC|LLC|CORP|OF|AND)\b/.test(
      name,
    )
  )
    return []
  const title = (x) =>
    x.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  const out = []
  for (const [i, part] of name.split(' & ').entries()) {
    const tokens = part.split(' ')
    const suffix =
      { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[
        tokens[tokens.length - 1]
      ] || null
    if (suffix) tokens.pop()
    if (
      tokens.length < 2 ||
      tokens.length > 3 ||
      tokens.some((t) => !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(t))
    )
      continue
    const last = i ? tokens.pop() : tokens.shift(),
      first = tokens.shift()
    if (last.length === 1 || first.length === 1) continue
    out.push({
      type: 'person',
      data: {
        first_name: title(first),
        last_name: title(last),
        middle_name: tokens.length ? title(tokens[0]) : null,
        suffix_name: suffix,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    })
  }
  return out
}
function mail(a) {
  const m = clean(a.StreetAddress)?.match(
    /^([1-9]\d*) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+) ([A-Z]+)(?: (?:APT |STE |UNIT |#)([A-Z0-9-]+))?$/,
  )
  const zip = clean(a.Zip)?.match(/^(\d{5})(?:-(\d{4}))?$/),
    city = clean(a.City)
  const suffixes = {
    LANE: 'Ln',
    LN: 'Ln',
    DRIVE: 'Dr',
    DR: 'Dr',
    ROAD: 'Rd',
    RD: 'Rd',
    ST: 'St',
    STREET: 'St',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    WAY: 'Way',
    CT: 'Ct',
    COURT: 'Ct',
    TRL: 'Trl',
    TRAIL: 'Trl',
    PL: 'Pl',
    PKWY: 'Pkwy',
    HWY: 'Hwy',
    AVE: 'Ave',
  }
  if (
    !m ||
    !suffixes[m[4]] ||
    !zip ||
    zip[1] === '00000' ||
    !city ||
    !/^[A-Z '-]+$/.test(city) ||
    a.State !== 'GA' ||
    /\b(?:UNKNOWN|NONE|TBD|NULL|REDACTED|UNASSIGNED|APT|UNIT|STE|N|E|S|W|NE|SE|SW|NW)\b/.test(
      m[3] + ' ' + city,
    )
  )
    return null
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffixes[m[4]],
    street_post_directional_text: null,
    unit_identifier: m[5] || null,
    city_name: city,
    state_code: a.State,
    country_code: 'US',
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
  }
}
// A representative parcel point, not a building or entrance coordinate.
// Intersect the middle latitude with every ring and use the widest inside span.
function parcelPoint(rings) {
  let min = 90,
    max = -90
  for (const ring of rings)
    for (const [, y] of ring) {
      min = Math.min(min, y)
      max = Math.max(max, y)
    }
  const latitude = (min + max) / 2
  const hits = []
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [u, v] = ring[i]
      if (y > latitude !== v > latitude)
        hits.push(x + ((u - x) * (latitude - y)) / (v - y))
    }
  hits.sort((a, b) => a - b)
  let width = 0,
    longitude
  for (let i = 1; i < hits.length; i += 2) {
    if (hits[i] - hits[i - 1] > width) {
      width = hits[i] - hits[i - 1]
      longitude = (hits[i] + hits[i - 1]) / 2
    }
  }
  if (!width || hits.length % 2)
    throw Error('Cannot locate parcel within polygon')
  return { latitude, longitude }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.url !== url ||
    req.method !== 'GET' ||
    q?.where?.length !== 1
  )
    throw invalidSourceRecord;
  const id = parcelId(/^ParcelNumber='([^']+)'$/.exec(q.where[0])?.[1])
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const { a, address, rings } = record(
    JSON.parse(await readCapture('parcel')),
    id,
  )
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request_parcel'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, key, data) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, source)
  }
  async function child(type, data, key = type, rel = type) {
    await emit(type, key, data)
    await link('property_has_' + rel, 'property', key)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(a.LegalDescription),
  }
  if (clean(a.SubdivisionName)) property.subdivision = clean(a.SubdivisionName)
  if (a.YearBuilt) {
    if (
      !Number.isInteger(a.YearBuilt) ||
      a.YearBuilt < 1000 ||
      a.YearBuilt >= 9999
    )
      throw Error('Invalid year built')
    property.property_structure_built_year = a.YearBuilt
    if (a.HeatedSquareFeet > 0 && a.ImprovementValue > 0)
      property.build_status = 'Improved'
  }
  await emit('property', 'property', property)
  await child('parcel', { parcel_identifier: id })
  await child('normalized_address', address, 'normalized_address', 'address')
  if (rings.length === 1) {
    await emit('geometry', 'geometry_parcel', {
      polygon: rings[0].map(([longitude, latitude]) => ({
        longitude,
        latitude,
      })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry_parcel')
  }
  const lot =
    clean(a.SubdivisionLot) ||
    /\b(?:LT|LOT)\s+([A-Z]?\d+(?:-[A-Z0-9]+)?|[A-Z]-\d+)\b/i.exec(
      property.property_legal_description_text,
    )?.[1] ||
    null
  const block = clean(a.SubdivisionBlock)
  await child('location', {
    ...parcelPoint(rings),
    lot,
    block,
    township: null,
    range: null,
    section: null,
  })
  if (a.TotalAcres > 0 || a.Shape__Area > 0) {
    const acres = a.TotalAcres > 0 ? a.TotalAcres : null
    // WinGap reports zero acres on many improved sites. Only then use GIS area in square feet.
    const squareFeet = Math.round(acres ? acres * 43560 : a.Shape__Area)
    await child('lot', {
      lot_type:
        squareFeet > 10890
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: squareFeet,
      lot_size_acre: acres,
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
  }
  let index = 0
  async function layout(space_type, fields = {}) {
    const data = {
      space_type,
      space_type_index: String(++index),
      size_square_feet: null,
      flooring_material_type: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      is_finished: true,
      furnished: null,
      paint_condition: null,
      flooring_wear: null,
      clutter_level: null,
      visible_damage: null,
      countertop_material: null,
      cabinet_style: null,
      fixture_finish_quality: null,
      design_style: null,
      natural_light_quality: null,
      decor_elements: null,
      pool_type: null,
      pool_equipment: null,
      spa_type: null,
      safety_features: null,
      view_type: null,
      lighting_features: null,
      condition_issues: null,
      is_exterior: false,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
      ...fields,
    }
    await child('layout', data, 'layout_' + index)
  }
  // Only assessed heated living space and counted bathrooms of built houses
  // support finished interior layouts. No finish evidence for attics or basements.
  if (
    property.build_status === 'Improved' &&
    /^H(?:SE|OUSE)?[ /]/i.test(property.property_legal_description_text)
  ) {
    await layout('Living Area', {
      heated_area_sq_ft: a.HeatedSquareFeet,
      built_year: a.YearBuilt || null,
    })
    for (const [count, type] of [
      [a.NumberOfFullBaths, 'Full Bathroom'],
      [a.NumberOfHalfBaths, 'Half Bathroom / Powder Room'],
    ]) {
      if (count == null) continue
      if (!Number.isSafeInteger(count) || count < 0 || count > 999)
        throw Error('Invalid bathroom count')
      for (let n = 0; n < count; n++) await layout(type)
    }
  }
  const parties = owners(a),
    mailing = mail(a)
  if (parties.length && mailing)
    await emit('normalized_address', 'normalized_address_mail', mailing)
  for (const [i, { type, data }] of parties.entries()) {
    const key = type + '_owner_' + i
    await emit(type, key, data)
    await link(type + '_has_property', key, 'property')
    if (mailing)
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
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
