// MassGIS L3_ASSESS. LOC_ID can identify multiple assessment rows for condos.
const service =
  'https://arcgisserver.digital.mass.gov/arcgisserver/rest/services/AGOL/MassachusettsPropertyTaxParcels/FeatureServer/'
const towns = [
  18, 25, 40, 46, 50, 65, 73, 78, 99, 101, 133, 175, 177, 187, 189, 199, 208,
  220, 238, 243, 244, 266, 285, 307, 317, 335, 336, 350,
]
const scope = 'TOWN_ID IN (' + towns.join(',') + ')'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const locId = (id) =>
  typeof id === 'string' && /^[FM]_\d{5,7}_\d{6,8}$/.test(id)
// MA_PROP_ID is MassGIS's unique assessor record key, including individual units.
const validId = (id) =>
  locId(id) ||
  (typeof id === 'string' &&
    /^M[0-9]{3}_[A-Z0-9][A-Z0-9 ._/-]{0,29}$/.test(id) &&
    id === id.trim() &&
    towns.includes(Number(id.slice(1, 4))))
function parcelQuery(id) {
  if (!validId(id)) throw invalidSourceRecord;
  return {
    where: [
      scope + ' AND ' + (locId(id) ? 'LOC_ID' : 'MA_PROP_ID') + "='" + id + "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features
}
function assessment(data, id) {
  const features = rows(data)
  if (features.length !== 1)
    throw invalidSourceRecord;
  const a = features[0].attributes
  if (
    !locId(a.LOC_ID) ||
    (locId(id) ? a.LOC_ID : a.MA_PROP_ID) !== id ||
    !towns.includes(a.TOWN_ID) ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !clean(a.PROP_ID) ||
    !Number.isSafeInteger(a.FY) ||
    a.FY < 1900 ||
    a.FY > 2100 ||
    clean(a.MA_PROP_ID) !==
      'M' + String(a.TOWN_ID).padStart(3, '0') + '_' + clean(a.PROP_ID)
  )
    throw invalidSourceRecord;
  return a
}
function boundaryQuery(a) {
  return {
    where: ['TOWN_ID=' + a.TOWN_ID + " AND LOC_ID='" + a.LOC_ID + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function boundary(data, a) {
  const features = rows(data)
  if (
    features.some(
      ({ attributes: b }) =>
        b.LOC_ID !== a.LOC_ID || b.TOWN_ID !== a.TOWN_ID || b.NO_MATCH === 'Y',
    )
  )
    throw invalidSourceRecord;
  // The schema has no holes or multipart geometry.
  if (features.length !== 1 || features[0].geometry?.rings?.length !== 1)
    return null
  const ring = features[0].geometry.rings[0]
  if (
    data.spatialReference?.wkid !== 4326 ||
    ring.length < 4 ||
    String(ring[0]) !== String(ring[ring.length - 1]) ||
    new Set(ring.map(String)).size < 3 ||
    ring.some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -72 ||
        x > -70 ||
        y < 41.8 ||
        y > 43,
    )
  )
    throw invalidSourceRecord;
  return {
    polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
  }
}
function date(a) {
  const d = clean(a.LS_DATE)
  if (
    !/^(?:18|19|20)\d{6}$/.test(d) ||
    ['18991230', '18991231', '19000101', '19700101'].includes(d) ||
    Number(d.slice(0, 4)) > a.FY
  )
    return null
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
  const parsed = new Date(iso)
  return Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === iso
    ? iso
    : null
}
function allocationQuery(a) {
  if (
    !date(a) ||
    !/^\d{8}$/.test(a.LS_DATE) ||
    !Number.isSafeInteger(a.LS_PRICE) ||
    a.LS_PRICE <= 1
  )
    return null
  // A repeated date/amount or recorded reference is not a per-parcel allocation.
  const clauses = [
    "(LS_DATE='" + a.LS_DATE + "' AND LS_PRICE=" + a.LS_PRICE + ')',
  ]
  if ([a.LS_BOOK, a.LS_PAGE].every((x) => /^\d+$/.test(x) && Number(x) > 0))
    clauses.push(
      "(LS_BOOK='" + a.LS_BOOK + "' AND LS_PAGE='" + a.LS_PAGE + "')",
    )
  if (!clean(a.LS_BOOK) && /^\d{5,}$/.test(a.LS_PAGE) && Number(a.LS_PAGE) > 0)
    clauses.push(
      '(TOWN_ID=' +
        a.TOWN_ID +
        " AND LS_PAGE='" +
        a.LS_PAGE +
        "' AND (LS_BOOK IS NULL OR LS_BOOK=''))",
    )
  if (/^[A-Z0-9-]+$/.test(a.REG_ID || '') && !/^0+$/.test(a.REG_ID))
    clauses.push("REG_ID='" + a.REG_ID + "'")
  return {
    where: [scope + ' AND (' + clauses.join(' OR ') + ')'],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale allocation count')
  return data.count
}
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  // A possessive 'S otherwise matches the schema's standalone south directional.
  const name = tokens.join(' ').replace(/([A-Z])'S\b/g, '$1S')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
// MassGIS town numbers validate a reported CITY. Never fill a missing CITY from TOWN_ID.
const municipalities =
  'AVON|BELLINGHAM|BRAINTREE|BROOKLINE|CANTON|COHASSET|DEDHAM|DOVER|FOXBOROUGH|FRANKLIN|HOLBROOK|MEDFIELD|MEDWAY|MILLIS|MILTON|NEEDHAM|NORFOLK|NORWOOD|PLAINVILLE|QUINCY|RANDOLPH|SHARON|STOUGHTON|WALPOLE|WELLESLEY|WESTWOOD|WEYMOUTH|WRENTHAM'.split(
    '|',
  )
function isCondo(a) {
  return (
    /^102/.test(clean(a.USE_CODE)) ||
    /\bCONDO(?:MINIUM)?\b/.test(clean(a.STYLE))
  )
}
function address(a) {
  const primary = clean(a.ADDR_NUM),
    street = clean(a.FULL_STR),
    site = clean(a.SITE_ADDR),
    reportedCity = clean(a.CITY),
    location = clean(a.LOCATION),
    // Holbrook's published situs columns contain the locality in LOCATION and the state in CITY.
    shifted =
      a.TOWN_ID === 133 && reportedCity === 'MA' && location === 'HOLBROOK',
    city = shifted ? location : reportedCity,
    secondary = shifted ? '' : location,
    zip = clean(a.ZIP)
  // A separate single letter between house number and the entire FULL_STR
  // is a house-number suffix, unlike a secondary location after the street.
  const suffix = /^([1-9]\d*) ([A-Z]) (.+)$/.exec(site)
  const splitSuffix =
    suffix &&
    suffix[1] === primary &&
    suffix[3] === street &&
    !/^[NSEW]$/.test(suffix[2])
  const number = splitSuffix ? primary + suffix[2] : primary
  const base = splitSuffix ? site : number + ' ' + street
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !street ||
    bad.test(site) ||
    (site && !(site === base || site.startsWith(base + ' '))) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    bad.test(city) ||
    city === 'NA' ||
    (zip && !/^0(?:1[57]|2[0134])\d{2}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const municipality = city === 'FOXBORO' ? 'FOXBOROUGH' : city
  if (municipalities[towns.indexOf(a.TOWN_ID)] !== municipality)
    throw Error('Conflicting or unsupported municipal situs')
  const parts = streetParts(street)
  if (
    clean(a.FULL_STR_STD) &&
    JSON.stringify(parts) !== JSON.stringify(streetParts(clean(a.FULL_STR_STD)))
  )
    throw Error('Conflicting standardized street')
  const condo = isCondo(a)
  if (condo && /^\d/.test(site.slice(base.length).trim()) && !secondary)
    throw invalidSourceRecord;
  const units = [site.slice(base.length).trim(), secondary]
    .filter(Boolean)
    .map((s) => {
      const m =
        /^(?:(?:UNIT|APT|SUITE|STE)(?:\s+#?\s*|#)|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(
          s,
        )
      const unit =
        m?.[1] || (condo && /^(?:[A-Z]|[A-Z]?\d+[A-Z]?)$/.test(s) ? s : null)
      if (
        !unit ||
        bad.test(unit) ||
        /^(?:0+|NA|REAR|SIDE|TBA|UNIT|APT|PENDING|SUITE|STE|NONE|TBA)$/.test(
          unit,
        )
      )
        throw invalidSourceRecord;
      return unit
    })
  if (new Set(units).size > 1 || (condo && !units.length))
    throw Error('Conflicting or missing condo unit')
  return {
    country_code: 'US',
    state_code: 'MA',
    county_name: 'Norfolk',
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: number,
    ...parts,
    unit_identifier: units[0] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    used = new Set()
  const id = captures
    .find((c) => c.name === 'source')
    ?.request.multiValueQueryString.where[0].match(
      /(?:LOC_ID|MA_PROP_ID)='([^']+)'$/,
    )?.[1]
  if (
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function read(name, layer, filters) {
    const req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (
      req?.url !== service + layer + '/query' ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(filters).length ||
      Object.keys(filters).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(filters[k]),
      )
    )
      throw Error('Unexpected ' + name + ' request')
    used.add(name)
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type, source = 'source') {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }
  const a = assessment(await read('source', 4, parcelQuery(id)), id)
  const site = address(a)
  const identifier = locId(id) ? a.LOC_ID : a.MA_PROP_ID
  const code = clean(a.USE_CODE).slice(0, 3)
  const residential = /^1\d\d$/.test(code)
  const land = /^13[012]$/.test(code)
  const prop = {
    parcel_identifier: identifier,
    property_legal_description_text: null,
  }
  if (isCondo(a)) {
    prop.property_type = 'Unit'
    prop.ownership_estate_type = 'Condominium'
  } else if (land) prop.property_type = 'LandParcel'
  else if (
    a.YEAR_BUILT > 0 ||
    a.BLDG_VAL > 0 ||
    a.BLD_AREA > 0 ||
    a.RES_AREA > 0
  )
    prop.property_type = 'Building'
  else throw Error('Unsupported property classification')
  if (residential) prop.property_usage_type = 'Residential'
  if (/^3\d\d$/.test(code)) prop.property_usage_type = 'Commercial'
  if (/^4\d\d$/.test(code)) prop.property_usage_type = 'Industrial'
  if (
    ['CONDO-TNHS', 'TOWNHSE-END', 'TOWNHSE-MID', 'TOWNHOUSE'].includes(
      clean(a.STYLE),
    )
  )
    prop.structure_form = 'TownhouseRowhouse'
  if (
    code === '130' &&
    a.BLDG_VAL === 0 &&
    !a.YEAR_BUILT &&
    a.BLD_AREA === 0 &&
    a.RES_AREA === 0
  )
    prop.build_status = 'VacantLand'

  if (clean(a.STYLE) === 'DET CONDO')
    prop.structure_form = 'SingleFamilyDetached'
  if (
    Number.isInteger(a.YEAR_BUILT) &&
    a.YEAR_BUILT >= 1600 &&
    a.YEAR_BUILT <= a.FY
  )
    prop.property_structure_built_year = a.YEAR_BUILT
  if (Number.isInteger(a.UNITS) && a.UNITS > 0) prop.number_of_units = a.UNITS
  if (clean(a.ZONING) && !bad.test(clean(a.ZONING)))
    prop.zoning = clean(a.ZONING)
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // The required location schema has no field for MassGIS map or CAMA identifiers.
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  const query = Object.entries(parcelQuery(id))
    .map(
      ([key, [val]]) =>
        key +
        '=' +
        encodeURIComponent(val)
          .replace(/\(/g, '%28')
          .replace(/\)/g, '%29')
          .replace(/'/g, '%27')
          .replace(/\*/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'MassGIS assessment ' + id + '.json',
    original_url: service + '4/query?' + query,
  })
  await link('property_has_file', 'property', 'file')
  const blank = (fields) =>
    Object.fromEntries(fields.split(' ').map((k) => [k, null]))
  await emit('parcel', { parcel_identifier: identifier })
  await link('property_has_parcel', 'property', 'parcel')
  const polygon = locId(id)
    ? boundary(await read('boundary', 1, boundaryQuery(a)), a)
    : null
  if (polygon) {
    await emit('geometry', polygon, 'geometry', 'boundary')
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (
    Number.isFinite(a.LOT_SIZE) &&
    a.LOT_SIZE > 0 &&
    ['A', 'S'].includes(a.LOT_UNITS)
  ) {
    const lot = blank(
      'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
    )
    if (a.LOT_UNITS === 'A') lot.lot_size_acre = a.LOT_SIZE
    else if (Number.isSafeInteger(a.LOT_SIZE)) lot.lot_area_sqft = a.LOT_SIZE
    else lot.lot_size_acre = a.LOT_SIZE / 43560
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const style = [
    'Colonial',
    'Ranch',
    'Contemporary',
    'Victorian',
    'Tudor',
    'Craftsman',
    'Farmhouse',
  ].find((v) => v.toUpperCase() === clean(a.STYLE))
  const numeric = /^\d+(?:\.\d+)?$/.test(clean(a.STORIES))
    ? Number(a.STORIES)
    : null
  if (numeric > 0 && a.STORIES_NUM > 0 && numeric !== a.STORIES_NUM)
    throw Error('Conflicting story heights')
  const stories = a.STORIES_NUM > 0 ? a.STORIES_NUM : numeric
  const detached = clean(a.STYLE) === 'DET CONDO'
  if (style || stories > 0 || detached) {
    const structure = blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    )
    if (detached) structure.attachment_type = 'Detached'
    if (style) structure.architectural_style_type = style
    if (stories > 0) structure.number_of_stories = stories
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // OWNER1 is the current assessment owner, not a documented party to the last sale.
  const owner = clean(a.OWNER1)
  // Wrentham lists the family name first, including for generational suffixes.
  const generation =
    a.TOWN_ID === 350 &&
    /^([A-Z'-]{2,}),? ([A-Z'-]{2,}) ([A-Z]+) (II|III|IV)$/.exec(owner)
  const people = []
  if (
    !bad.test(owner) &&
    !/\b(?:TRUST|TR|TRUSTEE|TRS|TRUSTEES|ET|ETAL|ESTATE|FAMILY|PROPERTIES|PARTNERS|ASSOCIATES|HOLDINGS|BANK|TOWN|CITY|CHURCH|REALTY|JR|SR|II|III|IV|LLC|INC|LP|CORP|LTD|CO|COMPANY)\b/.test(
      generation ? generation.slice(1, 4).join(' ') : owner,
    )
  ) {
    // Require a surname-first assessor pattern with a trailing initial, or an explicit comma.
    const one =
      /^([A-Z'-]{2,}),? ([A-Z'-]{2,}) ([A-Z])\.?$/.exec(owner) ||
      /^([A-Z'-]{2,}), ([A-Z'-]{2,})$/.exec(owner)
    const pair =
      /^([A-Z]{2,}) ([A-Z]{2,}) ([A-Z]) \1 ([A-Z]{2,}) ([A-Z])$/.exec(owner)
    const title = (s) =>
      s?.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase()) || null
    function person(last, first, middle, suffix_name = null) {
      if ([last, first].every((x) => /^[A-Z]+(?:[-'][A-Z]+)*$/.test(x)))
        people.push({
          type: 'person',
          value: {
            ...blank(
              'birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status',
            ),
            last_name: title(last),
            first_name: title(first),
            middle_name: title(middle),
            suffix_name,
          },
        })
    }
    if (generation) person(...generation.slice(1))
    if (one) person(one[1], one[2], one[3])
    // Holbrook publishes the assessor surname before the given name.
    const simple =
      a.TOWN_ID === 133 && /^([A-Z'-]{2,}) ([A-Z'-]{2,})(?: \+)?$/.exec(owner)
    if (simple) person(simple[1], simple[2])
    if (pair) {
      person(pair[1], pair[2], pair[3])
      person(pair[1], pair[4], pair[5])
    }
  } else if (
    !bad.test(owner) &&
    !/\b(?:TRUSTEE|ET AL)\b|[;&]/.test(owner) &&
    /\b(?:LLC|INC|LLP|CORP|COMPANY|LTD)\.?$/.test(owner)
  )
    people.push({
      type: 'company',
      value: { name: owner, sunbiz_document_number: null },
    })
  if (people.length) {
    let mail
    const mailingLine = clean(a.OWN_ADDR)
    const split = /^([1-9]\d*) ([A-Z]) (.+)$/.exec(mailingLine)
    const match =
      split &&
      split[1] + split[2] === site.street_number &&
      split[3] === clean(a.FULL_STR) &&
      clean(a.OWN_CITY) === site.city_name &&
      clean(a.OWN_STATE) === 'MA'
        ? [mailingLine, split[1] + split[2], split[3]]
        : /^([1-9]\d*[A-Z]?) (.+)$/.exec(mailingLine)
    if (
      match &&
      /^[A-Z]{2}$/.test(clean(a.OWN_STATE)) &&
      /^[A-Z][A-Z '-]+$/.test(clean(a.OWN_CITY)) &&
      !bad.test(clean(a.OWN_CITY)) &&
      /^(?!00000)\d{5}(?:-?\d{4})?$/.test(clean(a.OWN_ZIP))
    ) {
      const zip = clean(a.OWN_ZIP)
      try {
        mail = {
          country_code: 'US',
          state_code: clean(a.OWN_STATE),
          city_name: clean(a.OWN_CITY),
          postal_code: zip.slice(0, 5) || null,
          plus_four_postal_code: zip.slice(5).replace('-', '') || null,
          street_number: match[1],
          ...streetParts(match[2]),
          unit_identifier: null,
          route_number: null,
        }
      } catch {
        /* Keep unresolved mailing lines in the capture. */
      }
    }
    if (mail)
      await emit('normalized_address', mail, 'normalized_address_mailing')
    for (const [i, { type, value }] of people.entries()) {
      const key = type + '_' + (i + 1)
      await emit(type, value, key)
      await link(type + '_has_property', key, 'property')
      if (mail)
        await link(
          type + '_has_mailing_address',
          key,
          'normalized_address_mailing',
        )
    }
  }
  if (
    !Number.isSafeInteger(a.FY) ||
    a.FY < 1900 ||
    a.FY > 2100 ||
    ![a.TOTAL_VAL, a.BLDG_VAL, a.LAND_VAL].some((v) => v != null) ||
    [a.TOTAL_VAL, a.BLDG_VAL, a.LAND_VAL, a.OTHER_VAL].some(
      (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
    )
  )
    throw Error('Missing or invalid fiscal assessment')
  // MassGIS explicitly cautions that other valuations may enter the total.
  await emit('tax', {
    tax_year: a.FY,
    property_assessed_value_amount: a.TOTAL_VAL ?? null,
    property_building_amount: a.BLDG_VAL ?? null,
    property_land_amount: a.LAND_VAL ?? null,
    monthly_tax_amount: null,
    period_end_date: null,
    period_start_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  const transfer = date(a)
  if (transfer) {
    const sale = { ownership_transfer_date: transfer }
    const allocation = allocationQuery(a)
    if (allocation && count(await read('allocation', 4, allocation)) === 1)
      sale.purchase_price_amount = a.LS_PRICE
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (allocation)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_allocation',
      )
    const deed = {}
    for (const [key, v] of [
      ['book', a.LS_BOOK],
      ['page', a.LS_PAGE],
    ])
      if (
        /^[0-9A-Z-]+$/.test(clean(v)) &&
        !bad.test(clean(v)) &&
        !/^0+$/.test(clean(v))
      )
        deed[key] = String(v).trim()
    if (Object.keys(deed).length) {
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  if (captures.length !== used.size) throw invalidSourceRecord;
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
