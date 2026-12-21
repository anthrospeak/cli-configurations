const url =
  'https://services.arcgis.com/p44fQSGBTnSRR4hh/arcgis/rest/services/STCH_Parcels_PUBLIC/FeatureServer/0/query'
const validID = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{4}\.\d{7}$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw invalidSourceRecord;
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw invalidSourceRecord;
  unit = unit || printed || null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    city_name: city,
    county_name: 'St. Charles',
    state_code: 'MO',
    country_code: 'US',
  }
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function query(id) {
  return {
    where: ["parcel_id='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (!validID(id) || a?.parcel_id !== id || !/^[A-Z0-9]{10}$/.test(a.account))
    throw invalidSourceRecord;
  if (
    a.parcelrepo &&
    ![
      'https://lookups.sccmo.org/assessor/details/' + a.account,
      'https://lookups.sccmo.org/assessor/details/' + a.account + '/1',
    ].includes(a.parcelrepo)
  )
    throw Error('Parcel report account conflict')
  if (a.sketch && !a.sketch.endsWith('/' + a.account + '/1'))
    throw Error('sketch account conflict')
  if (
    upper(a.Legal) !== upper(a.legal_desc) ||
    Number(a.YearBuilt) !== a.year_built
  )
    throw Error('Conflicting parcel data')
  const legal = upper(a.Legal),
    lot = upper(a.LotNumber)
  const line = upper(a.SiteAddres)
  if (
    !upper(a.SitusNumbe) ||
    !upper(a.SitusName) ||
    line !== upper(a.SitusNumbe) + ' ' + upper(a.SitusName) ||
    !/^63[0-3]\d{2}$/.test(clean(a.SitusZip))
  )
    throw Error('Incomplete or conflicting situs')
  const units = [...legal.matchAll(/\bUNIT +#?([A-Z0-9-]+)\b/g)]
  const condo = /\bCONDO(?:MINIUM)?S?\b/.test(legal + ' ' + upper(a.Subdivisio))
  const unit = units[0]?.[1] || null
  // A legal unit must be explicit, singular and corroborated by the assessor's
  // unit/lot field. Never substitute a mailing apartment for that identifier.
  if (
    units.length > 1 ||
    (unit &&
      (unit !== lot ||
        (!legal.endsWith('UNIT ' + unit) &&
          !legal.endsWith('UNIT #' + unit)))) ||
    (!unit && /\bUNITS?\b/.test(legal))
  )
    throw invalidSourceRecord;
  const site = address(line, clean(a.SitusZip), null, unit)
  if (condo && !site.unit_identifier) throw invalidSourceRecord;
  const muni = /^(?:CITY|VILLAGE|TOWN) OF ([A-Z .'-]+)$/.exec(
    upper(a.Municipali),
  )
  if (muni) site.municipality_name = muni[1]
  return { a, site, legal, lot, condo }
}

const title = 'City of St. Charles — STCH Parcels PUBLIC'
async function writer(ctx, request, title) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  return { link, emit, attach }
}

function transfers(a, legal) {
  const rows = []
  for (let i = 1; i <= 4; i++) {
    const stamp = a['SaleDate' + i],
      price = a['saleprice' + i],
      bookPage = clean(a['BookPage' + i])
    if (stamp == null && !bookPage && !price) continue
    let day = null
    if (stamp != null) {
      if (
        !Number.isSafeInteger(stamp) ||
        stamp % 86400000 !== 0 ||
        stamp > Date.now() ||
        stamp < Date.parse('1800-01-01')
      )
        throw invalidSourceRecord;
      day = new Date(stamp).toISOString().slice(0, 10)
      // Older imports cluster on the first of each month through November
      // 1999, especially 1980-01-01. Do not assert day-level precision.
      if (day === '1899-12-30' || (day < '1999-12-01' && day.endsWith('-01')))
        day = null
    }
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw invalidSourceRecord;
    const value = { ownership_transfer_date: day }
    // The feed uses zeros on no-price rows. Do not allocate nominal or
    // identified combined consideration across the properties involved.
    const multi =
      /\b(?:LOTS|MULTIPLE|MULTI[- ]?PARCEL|OTHER PARCELS|ET AL)\b|\bLOT +\S+ *(?:&|,|AND |THRU |TO )/.test(
        legal,
      )
    if (price > 1 && !multi) value.purchase_price_amount = price
    const parts = /^(\d+)-(\d+)$/.exec(bookPage)
    const deed =
      parts && +parts[1] && +parts[2]
        ? { book: parts[1], page: parts[2] }
        : null
    rows.push({
      i,
      value: day || value.purchase_price_amount ? value : null,
      deed,
      stamp,
    })
  }
  return rows.sort(
    (l, r) => (r.stamp ?? -Infinity) - (l.stamp ?? -Infinity) || l.i - r.i,
  )
}
function point(x, y) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -91.1 ||
    x >= -90.05 ||
    y <= 38.45 ||
    y >= 39.05
  )
    throw Error('Invalid parcel coordinate')
  return { longitude: x, latitude: y }
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const caps = input.captures.captures,
    request = caps[0]?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.parcel_id
  const q = request?.multiValueQueryString,
    expected = query(id)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'source' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw Error('Parcel request does not match evidence')
  const { a, site, legal, lot, condo } = record(data, id)
  if (
    a.most_rec_1 !== a.SaleDate1 ||
    a.most_recen !== a.saleprice1 ||
    clean(a.most_rec_2) !== clean(a.BookPage1)
  )
    throw Error('Conflicting latest transfer')
  const rows = transfers(a, legal)
  const references = new Set()
  for (const row of rows)
    if (row.deed) {
      const ref = row.deed.book + '-' + row.deed.page
      if (references.has(ref))
        throw Error('Duplicate or conflicting instrument')
      references.add(ref)
    }
  const kind = upper(a.proptype)
  const single = kind === 'SINGLE FAMILY RESIDENCE (R)',
    vacant = /^VACANT /.test(kind)
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: condo
      ? 'Condominium'
      : single
        ? 'SingleFamily'
        : vacant
          ? 'VacantLand'
          : site.unit_identifier
            ? 'Unit'
            : 'LandParcel',
  }
  if (condo) prop.ownership_estate_type = 'Condominium'
  if (kind.endsWith('(R)')) prop.property_usage_type = 'Residential'
  if (kind.endsWith('(C)')) prop.property_usage_type = 'Commercial'
  if (kind.endsWith('(A)')) prop.property_usage_type = 'Agricultural'
  if (clean(a.city_zone)) prop.zoning = clean(a.city_zone)
  if (clean(a.Subdivisio)) prop.subdivision = clean(a.Subdivisio)
  if (clean(a.YearBuilt) && clean(a.YearBuilt) !== '0') {
    if (
      !/^(?:17|18|19|20)\d\d$/.test(a.YearBuilt) ||
      +a.YearBuilt > new Date().getUTCFullYear() + 1 ||
      vacant
    )
      throw invalidSourceRecord;
    prop.property_structure_built_year = +a.YearBuilt
    prop.build_status = 'Improved'
  } else if (vacant) prop.build_status = 'VacantLand'
  if (Number.isSafeInteger(a.total_area) && a.total_area >= 10)
    prop.total_area = String(a.total_area)
  const m = /^https?:\/\/maps\.google\.com\/maps\?q=([\d.]+),(-[\d.]+)$/.exec(
    clean(a.google_map),
  )
  const pt = point(Number(a.longitude), Number(a.latitude))
  if (
    m &&
    (Math.abs(Number(m[2]) - pt.longitude) > 0.0001 ||
      Math.abs(Number(m[1]) - pt.latitude) > 0.0001)
  )
    throw invalidSourceRecord;
  const location = {
    township: null,
    range: null,
    section: /\bSEC(?:TION)? +(\d+)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK) +([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    ...pt,
  }
  const explicitLot = /\bLOT +([A-Z0-9-]+)\b/.exec(legal)?.[1]
  if (explicitLot && lot === explicitLot && !site.unit_identifier)
    location.lot = lot
  const { emit, attach, link } = await writer(ctx, request, title)
  await emit('property', prop)
  await attach('normalized_address', site)
  await attach('location', location)
  await link('property_has_file', 'property', 'file')

  await attach('parcel', { parcel_identifier: id })
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    if (data.spatialReference?.wkid !== 4326)
      throw Error('Unrecognized spatial reference')
    const polygon = rings[0].map(([x, y]) => point(x, y))
    if (
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1))
    )
      throw Error('Open parcel boundary')
    await emit('geometry', { polygon, ...pt })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = a.parcel_acr
  if (!condo && !site.unit_identifier && Number.isFinite(acres) && acres > 0) {
    await attach('lot', {
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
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
  // Style sometimes spells out a story count. No room finish or interior
  // conditions can be established from bedroom or bathroom counts.
  const story = /\b(\d)( 1\/2)? Story Building$/i.exec(clean(a.Style))
  const floors = story
    ? Number(story[1]) + (story[2] ? 0.5 : 0)
    : / - Two Story$/i.test(clean(a.Style))
      ? 2
      : null
  const material = new Map([
    ['VINYL', 'Vinyl Siding'],
    ['VINYL SIDING', 'Vinyl Siding'],
    ['BRICK', 'Brick'],
    ['STUCCO', 'Stucco'],
    ['CONCRETE BLOCK', 'Concrete Block'],
    ['WOOD SIDING', 'Wood Siding'],
  ]).get(upper(a.ExteriorWa))
  if (floors || material) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    if (floors) structure.number_of_stories = floors
    if (material) structure.exterior_wall_material_primary = material
    await attach('structure', structure)
  }
  // The assessor separates parties with '*', in surname-first order.
  // Preserve only complete individuals and unambiguous entity names.
  const parties = new Map()
  async function party(raw) {
    const text = upper(raw)
    if (parties.has(text)) return parties.get(text)
    let type, value
    if (
      /\b(?:LLC|LP|LLP|INC|CORP|PLC|LTD|TRUST COMPANY)(?: THE)?$/.test(text) ||
      /^BANK OF [A-Z ]+$/.test(text)
    ) {
      type = 'company'
      value = { name: text, sunbiz_document_number: null }
    } else {
      const m =
        /^([A-Z]{2,}) ([A-Z]{2,}?)(?: ([A-Z]+?))?(?: (JR|SR|II|III|IV))?$/.exec(
          text,
        )
      if (
        !m ||
        / AN .+/.test(text) ||
        /\b(ET|AL|AND|ESTATE|FAMILY|TRUST|TRUSTEE|TR|LIVING|SECRETARY|CORPORATION|CO|INVESTMENTS|HOMES|LLC|PROPERTIES|COUNTY|CITY|BANK|UNKNOWN|DEVELOPMENT|PROTECTION|DISTRICT|HOLDINGS|ASSOCIATION|SCHOOL|CHURCH|COMPANY|UNIVERSITY|BUILDERS|GROUP|ETUX|ETAL)\b/.test(
          text,
        )
      )
        return
      const title = (v) => (v ? v[0] + v.slice(1).toLowerCase() : null)
      const suffix = m[4] || (/^(?:SR|JR|II|III|IV)$/.test(m[3]) ? m[3] : null)
      type = 'person'
      value = {
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: m[3] === suffix ? null : title(m[3]),
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix,
        prefix_name: null,
        birth_date: null,
        veteran_status: null,
        us_citizenship_status: null,
      }
    }
    const name = await emit(type, value, type + '_' + (parties.size + 1))
    parties.set(text, { type, name })
    return { type, name }
  }
  let mail
  const parts = /^([^,]+), ([A-Z '-]+) MO, (\d{5}(?:-\d{4})?)$/.exec(
    upper(a.MailingAdd),
  )
  if (parts && !/\b(?:UNKNOWN|NONE|TBD|NULL|UNASSIGNED)\b/.test(parts[2])) {
    try {
      mail = address(parts[1], parts[3], parts[2])
      delete mail.county_name
    } catch {
      /* Unstructured mail remains in the source. */
    }
  }
  let mailingName
  for (const raw of new Set(clean(a.owner).split('*'))) {
    const owner = await party(raw)
    if (!owner) continue
    await link(owner.type + '_has_property', owner.name, 'property')
    if (mail) {
      if (!mailingName)
        mailingName = await emit(
          'normalized_address',
          mail,
          'normalized_address_mail',
        )
      await link(owner.type + '_has_mailing_address', owner.name, mailingName)
    }
  }
  for (const { i, value, deed } of rows) {
    const sale = value
      ? await emit('sales_history', value, 'sales_history_' + i)
      : null
    if (sale) await link('property_has_sales_history', 'property', sale)
    if (deed) {
      const key = await emit('deed', deed, 'deed_' + i)
      if (sale) await link('sales_history_has_deed', sale, key)
      await link('deed_has_file', key, 'file')
    }
    if (!sale) continue
    for (const raw of new Set(clean(a['PrevOwner' + i]).split('*'))) {
      const prior = await party(raw)
      if (prior) await link('sales_history_has_' + prior.type, sale, prior.name)
    }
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
