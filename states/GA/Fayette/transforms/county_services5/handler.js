// Fayette County's historical 2017 CAMA edition. The underlying polygon layer
// is named for its export date in 2018, not the assessment vintage.
const url =
  'https://services5.arcgis.com/Hg5aLg4LtSINzVWa/arcgis/rest/services/2017_CAMA/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:TBD|UNK|UNKNOWN|UNASSIGNED|UNNAMED|NONE|VACANT|NULL|NOT ASSIGNED|NO ADDRESS|N\/A|UNAVAILABLE|UNDEFINED)\b/
function parcelQuery(id) {
  if (typeof id !== 'string' || !/^\d{4}[A-Z0-9 ]{2}[A-Z0-9]{3,6}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["PARID='" + id + "'"],
    outFields: ['*'],
    returnCentroid: ['true'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function address(a) {
  const pre = clean(a.ADRDIR),
    post = clean(a.ADRSUF2),
    name = clean(a.ADRSTR),
    suf = clean(a.ADRSUF)
  const unit = clean(a.UNITNO),
    kind = clean(a.UNITDESC),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/
  const number = String(a.ADRNO) + clean(a.ADRADD)
  const full = [number, pre, name, suf, post, kind, unit].filter(Boolean).join(' ')
  const legalUnit = /\b(?:UNIT|SUITE)\s*#?\s*([A-Z0-9-]+)/.exec(clean(a.PROP_LOC))
  if (
    ![
      'PHYSICAL_ADDRESS',
      'ADRNO',
      'ADRADD',
      'ADRDIR',
      'ADRSTR',
      'ADRSUF',
      'ADRSUF2',
      'UNITNO',
      'UNITDESC',
      'UNIT',
    ].every((k) => Object.hasOwn(a, k)) ||
    !Number.isSafeInteger(a.ADRNO) ||
    a.ADRNO <= 0 ||
    !/^\d+[A-Z]?$/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT)\b/.test(name) ||
    (suf && !/^[A-Z]+$/.test(suf)) ||
    missing.test(full) ||
    clean(a.PHYSICAL_ADDRESS) !== full ||
    (kind && !/^(UNIT|STE|SUITE|APT|#)$/.test(kind)) ||
    (kind && !unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (legalUnit && legalUnit[1] !== unit) ||
    (!unit && a.UNIT > 0)
  )
    throw invalidSourceRecord;
  // CITY, STATE and ZIP5 are owner mailing fields. This layer has no situs locality.
  return {
    country_code: 'US',
    county_name: 'Fayette',
    state_code: 'GA',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_suffix_type: suf ? suf[0] + suf.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function unpack(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARID !== id ||
    a.PARCEL_NO !== id ||
    !(a.OBJECTID > 0)
  )
    throw invalidSourceRecord;
  address(a)
  return feature
}
function assessment(a) {
  if (
    ![a.LAND_TOTAL, a.BLDG_TOTAL, a.ASSD_VALUE, a.MKT_VALUE].every(
      (v) => Number.isFinite(v) && v >= 0,
    ) ||
    a.MKT_VALUE <= 0 ||
    a.LAND_TOTAL + a.BLDG_TOTAL !== a.MKT_VALUE ||
    a.ASSD_VALUE > a.MKT_VALUE
  )
    throw Error('Missing or inconsistent 2017 assessment')
  return {
    tax_year: 2017,
    property_building_amount: a.BLDG_TOTAL,
    property_land_amount: a.LAND_TOTAL,
    property_assessed_value_amount: a.ASSD_VALUE,
    property_market_value_amount: a.MKT_VALUE,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
function transfers(a) {
  const list = []
  for (const field of ['LAST', 'PREV']) {
    const date = a[field + '_SALE_DATE'],
      price = a[field + '_SALE_PRICE']
    if (price != null && (!Number.isSafeInteger(price) || price < 0))
      throw invalidSourceRecord;
    if (date == null || date === '') {
      if (price) throw invalidSourceRecord;
      continue
    }
    let iso
    if (field === 'LAST') {
      if (!Number.isSafeInteger(date) || date % 86400000) throw invalidSourceRecord;
      iso = new Date(date).toISOString().slice(0, 10)
    } else {
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
      if (!m) throw Error('Invalid previous sale date')
      iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    }
    if (
      iso <= '1901-01-01' ||
      iso > '2018-03-06' ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      (list.length && iso > list[0].iso)
    )
      throw invalidSourceRecord;
    const sale = { iso, price, field }
    // Only a count from the same layer. Do not retrieve another parcel or
    // allocate consideration shared by a deed or identical reported transfer.
    if (price > 0) {
      const [y, m, d] = iso.split('-')
      const dates = [
        ...new Set(
          [Number(m) + '/' + Number(d) + '/' + y, m + '/' + d + '/' + y, date].filter(
            (v) => typeof v === 'string',
          ),
        ),
      ]
      let clause =
        "(LAST_SALE_DATE=DATE '" +
        iso +
        "' AND LAST_SALE_PRICE=" +
        price +
        ") OR (PREV_SALE_DATE IN ('" +
        dates.join("','") +
        "') AND PREV_SALE_PRICE=" +
        price +
        ')'
      if (
        field === 'LAST' &&
        Number.isSafeInteger(a.DEED_BOOK) &&
        a.DEED_BOOK > 0 &&
        Number.isSafeInteger(a.DEED_PAGE) &&
        a.DEED_PAGE > 0
      )
        clause += ' OR (DEED_BOOK=' + a.DEED_BOOK + ' AND DEED_PAGE=' + a.DEED_PAGE + ')'
      sale.query = { where: [clause], returnCountOnly: ['true'], f: ['json'] }
    }
    list.push(sale)
  }
  return list
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Cannot verify transaction coverage')
  return data.count
}
function owners(a) {
  const people = []
  const title = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
  for (const value of [a.OWNER1, a.OWNER2]) {
    const name = clean(value).replace(/\./g, '')
    if (!name || missing.test(name) || /\b(?:ET AL|ESTATE|HEIRS|TRUST|TRUSTEE|C\/O)\b/.test(name))
      continue
    if (/\b(?:LLC|LLLP|LLP|LP|INC|CORP|LTD)$/.test(name)) {
      people.push(['company', { name: clean(value), sunbiz_document_number: null }])
      continue
    }
    const generation = /^([A-Z'-]+) (JR|SR|II|III|IV) ([A-Z'-]{2,})(?: ([A-Z'-]+))?$/.exec(name)
    const personName = generation
      ? [generation[1], generation[3], generation[4]].filter(Boolean).join(' ')
      : name
    if (
      /\b(?:GROUP|LAND|CITY|COUNTY|STATE|PROPERTIES|BANK|CHURCH|HOLDINGS|COMPANY|ASSOCIATION|DEVELOPMENT|INVESTMENTS|JR|SR|III|II|IV|AND)\b/.test(
        personName,
      )
    )
      continue
    const m = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?(?: & ([A-Z'-]+)(?: ([A-Z'-]+))?)?$/.exec(
      personName,
    )
    if (!m || m[2].length < 2 || m[1].length < 2) continue
    for (const k of m[4] ? [2, 4] : [2])
      people.push([
        'person',
        {
          first_name: title(m[k]),
          last_name: title(m[1]),
          middle_name: title(m[k + 1]),
          birth_date: null,
          prefix_name: null,
          suffix_name: generation ? { JR: 'Jr.', SR: 'Sr.' }[generation[2]] || generation[2] : null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ])
  }
  return people
}
function mailing(a) {
  const city = clean(a.CITY),
    state = clean(a.STATE),
    zip = clean(a.ZIP5)
  const m = /^([1-9]\d*[A-Z]?) (.+) ([A-Z]+)$/.exec(clean(a.STREET_ADDRESS))
  if (
    !m ||
    clean(a.STREET_ADDRESS2) ||
    missing.test(m[0] + ' ' + city) ||
    !/^\d{5}$/.test(zip) ||
    !/^[A-Z ]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^[A-Z0-9 '.-]+$/.test(m[2]) ||
    /\b(?:UNIT|SUITE|STE|APT|BLDG|N|S|E|W|NE|NW|SE|SW)\b/.test(m[2])
  )
    return
  const suffix = {
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    LANE: 'Ln',
    LN: 'Ln',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    CT: 'Ct',
    COURT: 'Ct',
    ST: 'St',
    STREET: 'St',
    AVE: 'Ave',
    AVENUE: 'Ave',
    WAY: 'Way',
    TRAIL: 'Trl',
    TRL: 'Trl',
    VISTA: 'Vis',
    VIS: 'Vis',
    HILL: 'Hl',
    HL: 'Hl',
  }[m[3]]
  if (!suffix) return
  return {
    street_number: m[1],
    street_name: m[2],
    street_suffix_type: suffix,
    city_name: city,
    postal_code: zip,
    state_code: state,
    country_code: 'US',
    street_pre_directional_text: null,
    street_post_directional_text: null,
    plus_four_postal_code: /^\d{4}$/.test(clean(a.ZIP4)) ? clean(a.ZIP4) : null,
    route_number: null,
    unit_identifier: null,
  }
}
async function mapPreparedRecord({ input, writeRelationship, writeJson, readCaptureBytes }) {
  const captures = input.captures.captures
  const id = /^PARID='([^']+)'$/.exec(
    captures.find((c) => c.name === 'parcel')?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  const source = (name) => 'source_http_request_' + name
  const seen = new Set()
  async function read(name, want) {
    const request = captures.find((c) => c.name === name)?.request,
      q = request?.multiValueQueryString
    if (
      seen.has(name) ||
      request?.method !== 'GET' ||
      request.url !== url ||
      Object.keys(request).some((k) => !['url', 'method', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.entries(want).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Fayette capture ' + name)
    seen.add(name)
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function entity(type, value, suffix = '') {
    const name = type + suffix
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source('parcel'))
    return name
  }
  const data = await read('parcel', parcelQuery(id))
  const feature = unpack(data, id),
    a = feature.attributes,
    site = address(a)
  const legal = clean(a.PROP_LOC)
  const property = {
    parcel_identifier: id,
    property_type: site.unit_identifier ? 'Unit' : 'LandParcel',
    property_legal_description_text:
      /\b(?:LOT|TRACT|UNIT|ACRES?|ACS|BLK|BLOCK)\b/.test(legal) && !missing.test(legal)
        ? legal
        : null,
  }
  if (clean(a.SUBDIVISION) && !missing.test(clean(a.SUBDIVISION)))
    property.subdivision = clean(a.SUBDIVISION)
  if (clean(a.ZONING) && !missing.test(clean(a.ZONING))) property.zoning = clean(a.ZONING)
  if (a.YRBLT) {
    if (!Number.isInteger(a.YRBLT) || a.YRBLT < 1600 || a.YRBLT > 2018)
      throw Error('Invalid building year')
    property.property_structure_built_year = a.YRBLT
  }
  if (a.YRBLT && a.BLDG_TOTAL > 0) property.build_status = 'Improved'
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }
  if (/^[RCIA]\d$/.test(a.BLDG_CODE) && a.BLDG_CODE[0] === a.LAND_CODE?.[0])
    property.property_usage_type = usage[a.BLDG_CODE[0]]
  await entity('property', property)
  await link('property_has_address', 'property', await entity('normalized_address', site))
  const original_url =
    url +
    '?' +
    Object.entries(parcelQuery(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  const file = await entity('file', { name: 'Fayette GA 2017 CAMA ' + id, original_url })
  await link('property_has_file', 'property', file)
  const lot = /\bLOT\s+([A-Z0-9-]+)/.exec(legal)?.[1],
    block = /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)/.exec(legal)?.[1]
  const { x: longitude, y: latitude } = feature.centroid ?? {}
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    longitude < -84.7 ||
    longitude > -84.3 ||
    latitude < 33.2 ||
    latitude > 33.6
  )
    throw invalidSourceRecord;
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      longitude,
      latitude,
      lot: lot || null,
      block: block || null,
      township: null,
      range: null,
      section: null,
    }),
  )
  await link('property_has_tax', 'property', await entity('tax', assessment(a)))
  const exempt = /^L[A-Z0-9]+$/.test(clean(a.HSTD_EXEMP))
  if (exempt) await entity('tax_exemption', { tax_year: 2017, exemption_type: 'Homestead' })
  await entity('tax_jurisdiction', {
    jurisdiction_name: 'Fayette County',
    jurisdiction_type: 'County',
  })
  await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  if (exempt) await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')

  const history = transfers(a)

  for (const [i, t] of history.entries()) {
    const facts = { ownership_transfer_date: t.iso }
    const key = t.field.toLowerCase()
    if (t.query) {
      const matches = count(await read(key, t.query))
      if (
        matches === 1 &&
        !/MULTI|PACKAGE|ASSEMBL|BULK|OTHER PARCEL|\d+ PARCELS|ADJOIN/.test(
          legal + ' ' + clean(a.COMMENTS),
        ) &&
        !history.some((o) => o !== t && o.iso === t.iso && o.price !== t.price)
      )
        facts.purchase_price_amount = t.price
    }
    const sale = await entity('sales_history', facts, '_' + key)
    if (t.query) await link('sales_history_has_source_http_request', sale, source(key))
    await link('property_has_sales_history', 'property', sale)
  }

  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }))
  const rings = feature.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length)
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      ring.length < 4 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -84.7 ||
          x > -84.3 ||
          y < 33.2 ||
          y > 33.6,
      ) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
    if (rings.length === 1)
      await link(
        'parcel_has_geometry',
        'parcel',
        await entity('geometry', {
          polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
        }),
      )
  }
  // GeometryProperties labels Shape__Area in local State Plane feet even
  // when the returned coordinates are reprojected. A unit footprint is not a lot.
  const mappedArea =
    data.geometryProperties?.units === 'esriFeet' &&
    data.geometryProperties.shapeAreaFieldName === 'Shape__Area' &&
    !site.unit_identifier
      ? a.Shape__Area
      : null
  const footprint = a.TOTAL_ACRES > 0 ? a.TOTAL_ACRES * 43560 : mappedArea
  if (Number.isFinite(footprint) && footprint >= 1)
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type: null,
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
        lot_area_sqft: Math.round(footprint),
        lot_size_acre: a.TOTAL_ACRES > 0 ? a.TOTAL_ACRES : footprint / 43560,
      }),
    )
  if (a.HEIGHT > 0 || a.BSMT_FINISH > 0) {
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
    if (a.HEIGHT > 0) structure.number_of_stories = a.HEIGHT
    if (a.BSMT_FINISH > 0) structure.finished_basement_area = a.BSMT_FINISH
    await link('property_has_structure', 'property', await entity('structure', structure))
  }
  if (a.FIXTOT > 0)
    await link(
      'property_has_utility',
      'property',
      await entity('utility', {
        cooling_system_type: null,
        heating_system_type: null,
        public_utility_type: null,
        sewer_type: null,
        water_source_type: null,
        plumbing_system_type: null,
        plumbing_system_type_other_description: null,
        electrical_panel_capacity: null,
        electrical_wiring_type: null,
        hvac_condensing_unit_present: null,
        electrical_wiring_type_other_description: null,
        solar_panel_type: null,
        solar_panel_type_other_description: null,
        smart_home_features: null,
        smart_home_features_other_description: null,
        hvac_unit_condition: null,
        hvac_unit_issues: null,
        plumbing_fixture_count: a.FIXTOT,
      }),
    )
  const parties = owners(a),
    mail = mailing(a)
  if (parties.length && mail) await entity('normalized_address', mail, '_mail')
  for (const [i, [type, fields]] of parties.entries()) {
    const ref = await entity(type, fields, '_' + i)
    await link(type + '_has_property', ref, 'property')
    if (mail) await link(type + '_has_mailing_address', ref, 'normalized_address_mail')
  }

  if (seen.size !== captures.length) throw invalidSourceRecord;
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
