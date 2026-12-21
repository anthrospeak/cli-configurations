const url = 'https://gis.orangecountync.gov/arcgis/rest/services/WebIdentifyService/MapServer/find'
const valid = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
const query = (id) => ({
  searchText: [id],
  searchFields: ['PIN'],
  layers: ['0,6'],
  contains: ['false'],
  returnGeometry: ['true'],
  sr: ['4326'],
  f: ['json'],
})
const clean = (v) => (v == null || v === 'Null' ? '' : v.trim().replace(/\s+/g, ' ').toUpperCase())
function record(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.results?.length !== 2 ||
    data.results.some((r) => r.value !== id || r.foundFieldName !== 'PIN' || r.attributes.PIN !== id)
  )
    throw invalidSourceRecord;
  const parcel = data.results.find((r) => r.layerId === 6 && r.layerName === 'Parcels')
  const site = data.results.find((r) => r.layerId === 0 && r.layerName === 'Addresses')
  const a = site?.attributes,
    p = parcel?.attributes
  if (
    p?.PINSTATUS !== 'ACTIVE' ||
    a?.Status !== 'Active' ||
    a.County !== 'ORANGE COUNTY' ||
    a.Country !== 'US' ||
    a.State !== 'NC' ||
    a.PrimaryFlag !== 'YES' ||
    !clean(a.Add_St)
  )
    throw invalidSourceRecord;
  return { p, a, parcel, site }
}
function address(a) {
  const dir = (v) =>
    ({
      NORTH: 'N',
      SOUTH: 'S',
      EAST: 'E',
      WEST: 'W',
      NORTHWEST: 'NW',
      SOUTHWEST: 'SW',
      NORTHEAST: 'NE',
      SOUTHEAST: 'SE',
    })[clean(v)] || clean(v)
  const num = clean(a.HouseNum),
    name = clean(a.Name),
    pre = dir(a.DirPrefix),
    post = dir(a.DirSuffix)
  const unit = clean(a.UnitNum),
    city = clean(a['Postal Community Name']),
    zip = clean(a['Postal Code']),
    plus = clean(a['ZIP Plus 4'])
  const type = clean(a['Legacy Street Name Type'])
  const forms = {
    RD: 'ROAD',
    DR: 'DRIVE',
    LN: 'LANE',
    ST: 'STREET',
    CT: 'COURT',
    TRL: 'TRAIL',
    AVE: 'AVENUE',
    CIR: 'CIRCLE',
    PL: 'PLACE',
    HWY: 'HIGHWAY',
    BLVD: 'BOULEVARD',
    WAY: 'WAY',
    TER: 'TERRACE',
    PKWY: 'PARKWAY',
    LOOP: 'LOOP',
    RUN: 'RUN',
    PATH: 'PATH',
    XING: 'CROSSING',
    TRCE: 'TRACE',
    PT: 'POINT',
    CV: 'COVE',
    WALK: 'WALK',
  }
  const line = [num, pre, name, type, post].filter(Boolean).join(' ')
  const street = clean(a.Add_St)
  if (
    !/^[1-9]\d*$/.test(num) ||
    (clean(a['Address Number']) && num !== clean(a['Address Number'])) ||
    num !== clean(a.Address) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    name !== clean(a['Street Name']) ||
    (clean(a['Legacy Street Name']) && name !== clean(a['Legacy Street Name'])) ||
    [pre, post].some((x) => x && !/^(N|NE|NW|S|SE|SW|E|W)$/.test(x)) ||
    pre !== dir(a['Street Name Pre Directional']) ||
    pre !== clean(a['Legacy Street Name Pre Directional']) ||
    post !== dir(a['Street Name Post Directional']) ||
    post !== clean(a['Legacy Street Name Post Directional']) ||
    !forms[type] ||
    forms[type] !== clean(a.Type) ||
    forms[type] !== clean(a['Street Name Post Type']) ||
    [
      'BuildNum',
      'Building',
      'Floor',
      'Room',
      'Seat',
      'HouseNumExt',
      'Address Number Suffix',
      'Address Number Prefix',
      'Additional Location Information',
    ].some((k) => clean(a[k])) ||
    unit !== clean(a.Unit) ||
    (unit && !/^(?!0+$)[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (street !== line &&
      (!unit ||
        ![line + ' ' + unit, line + ' #' + unit, line + ' UNIT ' + unit, line + ' APT ' + unit].includes(
          street,
        ))) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^(?!00000|99999)\d{5}$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (clean(a.ZipCode) && clean(a.ZipCode) !== zip + ' - ' + city) ||
    [name, city, unit].some((x) =>
      /\b(UNKNOWN|UNASSIGNED|UNNAMED|UNK|NOT AVAILABLE|NONE|NULL|TBD|NO ADDRESS|NO SITUS|NA|VARIOUS|VACANT|MULTIPLE|UNIT|SUITE|APT|STE|PO BOX|UNINCORPORATED|ORANGE COUNTY)\b/.test(
        x,
      ),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: num,
    street_name: name,
    street_suffix_type: type[0] + type.slice(1).toLowerCase(),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Orange',
    country_code: 'US',
    state_code: 'NC',
    postal_code: zip,
    plus_four_postal_code: plus || null,
  }
}
function sale(p) {
  const raw = clean(p.DATESOLD)
  if (!raw) return null
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing full sale date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  // TAXSTAMPS and STAMPVALUE do not establish allocated consideration.
  return { ownership_transfer_date: date }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString,
    id = q?.searchText?.[0]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'pin' ||
    req.method !== 'GET' ||
    req.url !== url ||
    !valid(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v)) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { p, a, parcel, site } = record(JSON.parse(await readCapture('pin')), id)
  const loc = address(a),
    { x, y, spatialReference } = site.geometry
  if (
    spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -80 ||
    x > -78 ||
    y < 35 ||
    y > 37
  )
    throw Error('Unexpected location')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'link_' + ++seq, type, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', req)
  const count = Number(clean(p.BLDGCNT)),
    year = Number(clean(p.YEARBUILT)),
    area = Number(clean(p.SQFT)),
    legal = clean(p.LEGAL_DESC)
  const property = {
    parcel_identifier: p.PIN,
    property_type: count > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  // SQFT is unqualified building area. Do not classify it as heated or livable.
  if (count === 1 && Number.isFinite(area) && area >= 10) property.total_area = String(area)
  if (count > 0) property.build_status = 'Improved'
  if (count === 1 && Number.isInteger(year) && year > 1600 && year < 2100)
    property.property_structure_built_year = year

  if (clean(p.SUBDIVISION_NAME)) property.subdivision = clean(p.SUBDIVISION_NAME)
  if (clean(a.LBCSCode) === 'RESIDENTIAL BUILDINGS') property.property_usage_type = 'Residential'
  if (count === 1 && clean(a.LBCSDesc) === 'RES-SINGLE FAMILY') property.number_of_units = 1
  if (count === 1 && clean(a.LBCSDesc) === 'RES-TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  await put('property', property)
  await put('normalized_address', loc)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    longitude: x,
    latitude: y,
    lot: clean(a.LotNum) || /\bLOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BL|BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: /\bSEC ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    range: null,
    township: clean(p.TOWNSHIP_NAME) || null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Orange County GIS PIN ' + id,
    original_url:
      url +
      '?' +
      Object.entries(query(id))
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&'),
  })
  await link('property_has_file', 'property', 'file')
  const transfer = sale(p)
  if (transfer) {
    await put('sales_history', transfer)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  if (transfer) {
    const ref = /^(\d+)\/(\d+)$/.exec(clean(p.DEEDREF))
    if (ref && Number(ref[1]) && Number(ref[2])) {
      await put('deed', { book: ref[1], page: ref[2] })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  await put('parcel', { parcel_identifier: p.PIN })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = parcel.geometry?.rings
  if (parcel.geometry?.spatialReference?.wkid !== 4326 || !rings?.length)
    throw invalidSourceRecord;
  if (rings.length === 1) {
    const points = rings[0]
    if (
      points.length < 4 ||
      JSON.stringify(points[0]) !== JSON.stringify(points.at(-1)) ||
      points.some(
        ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < -80 || x > -78 || y < 35 || y > 37,
      )
    )
      throw Error('Invalid parcel ring')
    await put('geometry', { polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = clean(p.UOM) === 'A' && Number(p.SIZE) > 0 ? Number(p.SIZE) : Number(clean(p.CALC_ACRES))
  if (acres > 0) {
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
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isInteger(count) && count > 0) {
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
    structure.number_of_buildings = count
    await put('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // Keep the owner's mailing address independent of the situs, including ZIP+4.
  const mailing =
    /^([1-9]\d*) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z][A-Z '-]*) (DR|RD|ST|LN|LANE|AVE|CT|PL|TRL|WAY)$/.exec(
      clean(p.ADDRESS1),
    )
  let mail
  if (
    mailing &&
    !clean(p.ADDRESS2) &&
    /^[A-Z][A-Z '-]+$/.test(clean(p.CITY)) &&
    /^[A-Z]{2}$/.test(clean(p.STATE)) &&
    /^(?!00000|99999)\d{5}(?:\d{4})?$/.test(clean(p.ZIPCODE)) &&
    !/\b(?:UNIT|APT|UNKNOWN|TBD|VACANT|NONE|UNASSIGNED|NULL|MULTIPLE|UNAVAILABLE)\b/.test(
      clean(p.ADDRESS1) + ' ' + clean(p.CITY),
    )
  ) {
    const [, number, pre, name, kind] = mailing
    mail = {
      street_number: number,
      street_name: name,
      street_suffix_type: kind === 'LANE' ? 'Ln' : kind.slice(0, 1) + kind.slice(1).toLowerCase(),
      street_pre_directional_text: pre || null,
      street_post_directional_text: null,
      route_number: null,
      unit_identifier: null,
      city_name: clean(p.CITY),
      state_code: clean(p.STATE),
      country_code: 'US',
      postal_code: p.ZIPCODE.slice(0, 5),
      plus_four_postal_code: p.ZIPCODE.slice(5) || null,
    }
  }
  let saved = false
  async function owner(type, key) {
    await link(type + '_has_property', key, 'property')
    if (mail) {
      if (!saved) await put('normalized_address', mail, 'normalized_address_mail')
      saved = true
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  for (const n of [1, 2]) {
    const raw = clean(p['OWNER' + n + '_FIRST'])
    const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[raw.split(' ').at(-1)]
    const first = suffix ? raw.slice(0, raw.lastIndexOf(' ')) : raw,
      last = clean(p['OWNER' + n + '_LAST'])
    if (!first && /\b(LLC|INC|CORP|LLP|LTD|COMPANY|ASSOCIATION)$/.test(last)) {
      const key = await put('company', { name: last, sunbiz_document_number: null }, 'company_' + n)
      await owner('company', key)
    } else if (
      /^[A-Z'-]+(?: [A-Z'-]+)*$/.test(last) &&
      /^[A-Z'-]+(?: [A-Z'-]+){0,2}$/.test(first) &&
      !/\b(TRUSTEE|TRUST|HEIRS|ET AL|ETAL|JR|SR|II|III|IV|ESTATE|AND|UNKNOWN|NONE|ETUX|ETVIR)\b/.test(
        first + ' ' + last,
      )
    ) {
      const [given, ...middle] = first.split(' ')
      const key = await put(
        'person',
        {
          first_name: title(given),
          last_name: title(last),
          middle_name: title(middle.join(' ')) || null,
          birth_date: null,
          prefix_name: null,
          suffix_name: suffix || null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'person_' + n,
      )
      await owner('person', key)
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
