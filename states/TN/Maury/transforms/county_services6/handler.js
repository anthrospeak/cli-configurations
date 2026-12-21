// City of Columbia GIS, Maury County Parcels
const url =
  'https://services6.arcgis.com/ubRvNDgGwwJuZMcL/arcgis/rest/services/Parcels/FeatureServer/1/query'
const valid = (id) => typeof id === 'string' && /^060(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`COUNTY_ID=60 AND GISLINK='${id}'`],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TR: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:[ -]?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:[ -]?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Maury',
  }
}

function select(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  const num = id.slice(-5, -2) + '.' + id.slice(-2)

  const p = row
  if (
    p.COUNTY_ID !== 60 ||
    p.JUR !== '060' ||
    p.COUNTY !== 'MAURY' ||
    p.GISLINK !== id ||
    p.GISLINK_1 !== id ||
    clean(p.GISLINK2) ||
    p.PARCEL_TYP !== 1 ||
    clean(p.PI) ||
    (clean(p.SI) && clean(p.SI) !== '000') ||
    p.PARID !== id.slice(3) + ' 000' ||
    p.PARCELWP !== num ||
    p.PARCEL !== id.slice(-5) ||
    clean(p.CMAP) !== id.slice(3, 7).trim() ||
    clean(p.GP) !== id[8].trim() ||
    ![id.slice(3, 6), clean(p.CMAP)].includes(clean(p.MAP)) ||
    clean(p.ID) !== clean([p.CMAP, p.GP, num].join(' ')) ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1 ||
    p.PARCELID !== '060 ' + p.PARID + ' ' + p.TAXYR
  )
    throw invalidSourceRecord;
  // ZIP and MAILCITY are mailing fields. The situs is printed street first.
  if (
    !/^[1-9]\d*[A-Z]?$/.test(clean(p.ST_NUM)) ||
    !clean(p.STREET) ||
    clean(p.ADDRESS) !== clean(p.STREET + ' ' + p.ST_NUM)
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: clean(p.ST_NUM) + ' ' + clean(p.STREET), state: 'TN' })
  return { p, site }
}

function assessment(p) {
  const use = p.LANDUSEVAL > 0
  if (
    ![p.LANDVAL, p.LANDUSEVAL, p.IMPVAL, p.APPRAISAL].every((v) => Number.isFinite(v) && v >= 0) ||
    (use ? p.LANDUSEVAL : p.LANDVAL) + p.IMPVAL !== p.APPRAISAL
  )
    throw Error('Inconsistent appraisal')
  return {
    tax_year: p.TAXYR,
    property_land_amount: use ? p.LANDUSEVAL : p.LANDVAL,
    property_building_amount: p.IMPVAL,
    ...(!use
      ? { property_market_value_amount: p.APPRAISAL }
      : clean(p.PT) === '11 AGRICULTURAL'
        ? { agricultural_valuation_amount: p.APPRAISAL }
        : {}),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}

function transfers(p) {
  const rows = []

  // Both sale columns can contain dated transfers. Check both for shared consideration.
  for (const prefix of ['', 'V_']) {
    const date = clean(p[prefix + 'SALEDATE']),
      price = p[prefix + 'PRICE'],
      deed = clean(p[prefix + 'DEEDBKPG'])
    const year = clean(p[prefix + 'SALEYEAR'])
    if (!date && !year && !price && !deed) continue
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
    if (
      !m ||
      m[3] !== year ||
      new Date(year + '-' + m[1] + '-' + m[2]).toISOString().slice(0, 10) !==
        year + '-' + m[1] + '-' + m[2]
    )
      throw invalidSourceRecord;
    const day = year + '-' + m[1] + '-' + m[2]
    if (deed && !/^[A-Z0-9-]+\/[A-Z0-9-]+$/.test(deed)) throw invalidSourceRecord;
    const [book, page] = deed.split('/')
    let q
    if (price > 0 && deed && clean(p[prefix + 'AR']) === 'A') {
      const where = ['', 'V_']
        .map((k) => `(${k}DEEDBKPG='${deed}' OR (${k}SALEDATE='${date}' AND ${k}PRICE=${price}))`)
        .join(' OR ')
      q = { where: [where], returnCountOnly: ['true'], f: ['json'] }
    }

    if (
      day < '1800-01-01' ||
      ['1899-12-30', '1900-01-01'].includes(day) ||
      Date.parse(day) > Date.now() ||
      (price != null && (!Number.isSafeInteger(price) || price < 0))
    )
      throw invalidSourceRecord;
    rows.push({ day, book, page, price, q })
  }
  if (
    rows.length === 2 &&
    (rows[0].day === rows[1].day ||
      (rows[0].book && rows[0].book === rows[1].book && rows[0].page === rows[1].page))
  )
    throw invalidSourceRecord;

  return rows.sort((a, b) => b.day.localeCompare(a.day))
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid transfer count')
  return data.count
}
function owner(raw) {
  if (
    !raw ||
    /\b(?:ETAL|ET AL|ETUX|ET UX|ETVIR|ET VIR|ET|TRUST|TR|TRUSTEE|ESTATE|HEIRS|UNKNOWN|UNLISTED|REDACTED|CONFIDENTIAL|WITHHELD)\b/.test(
      raw,
    )
  )
    return
  if (/^(?:C\/O|ATTN|%|CARE OF) /.test(raw)) return
  if (/ (?:L\.?L\.?C\.?|LTD|CORP|INC|LP|LLP)\.?$/.test(raw))
    return ['company', { name: raw, sunbiz_document_number: null }]
  if (
    /\b(?:OF|AND|OR)\b/.test(raw) ||
    !/^[A-Z]+(?:[-'][A-Z]+)*(?: [A-Z]+(?:[-'][A-Z]+)*){1,3}$/.test(raw) ||
    /\b(?:COMPANY|BANK|CHURCH|HOMES|ENTERPRISES|HOLDINGS|CONSTRUCTION|PROPERTIES|INVESTMENTS|COUNTY|CITY|DEVELOPMENT|PARTNERSHIP|LLC|INC|ASSOCIATION|FOUNDATION|PARTNERS|AUTHORITY|FAMILY)\b/.test(
      raw,
    )
  )
    return
  const parts = raw.split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts[0].length < 2) return
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  return [
    'person',
    {
      last_name: title(parts[0]),
      first_name: title(parts[1]),
      middle_name: parts[2] ? parts.slice(2).map(title).join(' ') : null,
      suffix_name: suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = /^COUNTY_ID=60 AND GISLINK='([^']+)'$/.exec(
    captures[0]?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  if (!valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(name, expected) {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      ) ||
      !input.capture_documents?.[name]
    )
      throw Error('Unexpected assessor evidence')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
  }
  const data = await source('parcel', query(id))
  const { p, site } = select(data, id)
  await emit('normalized_address', site)
  const property = {
    parcel_identifier: p.GISLINK,
    property_type:
      {
        '01 SINGLE FAMILY': 'SingleFamily',
        '02 DUPLEX': 'Duplex',
        '50 MANUFACTURED': 'ManufacturedHome',
      }[clean(p.IMP)] || (p.NUM_MH === 1 && p.BLDGS === 1 ? 'MobileHome' : 'LandParcel'),
    property_legal_description_text: null,
  }
  const usage = {
    '00 RESIDENTIAL': 'Residential',
    '08 COMMERCIAL': 'Commercial',
    '11 AGRICULTURAL': 'Agricultural',
    '10 FARM': 'Agricultural',
    '09 INDUSTRIAL': 'Industrial',
  }[clean(p.PT)]
  if (usage) property.property_usage_type = usage
  if (p.IMPVAL > 0) property.build_status = 'Improved'
  if (clean(p.SUBDIV) && !invalid.test(clean(p.SUBDIV))) property.subdivision = p.SUBDIV.trim()
  if (clean(p.ZONING) && !invalid.test(clean(p.ZONING))) property.zoning = p.ZONING.trim()
  if (p.BLDGS === 1 && Number.isInteger(p.YRBLT) && p.YRBLT >= 1700 && p.YRBLT <= p.TAXYR)
    property.property_structure_built_year = p.YRBLT
  if (p.BLDGS === 1 && Number.isInteger(p.EFFYRBLT) && p.EFFYRBLT >= 1700 && p.EFFYRBLT <= p.TAXYR)
    property.property_effective_built_year = p.EFFYRBLT
  // Commercial square footage is not residential living area.
  if (clean(p.IMP) === '215 GROCERY STORE') property.property_usage_type = 'RetailStore'
  if (
    p.SFLA > 0 &&
    Number.isSafeInteger(p.SFLA) &&
    !['08 COMMERCIAL', '09 INDUSTRIAL'].includes(clean(p.PT))
  )
    property.livable_floor_area = String(p.SFLA)
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    lot: clean(p.LOT) || null,
    block: clean(p.BLOCK) || null,
  })
  await link('property_has_location', 'property', 'location')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await emit('file', {
    original_url,
    name: 'City of Columbia GIS, Maury County Parcels',
  })
  await link('property_has_file', 'property', 'file')

  await emit('tax', assessment(p))
  await link('property_has_tax', 'property', 'tax')
  const sales = transfers(p)

  if (captures.length !== 1 + sales.filter((s) => s.q).length)
    throw invalidSourceRecord;
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i
    const sale = { ownership_transfer_date: s.day }
    if (s.q && count(await source('count' + i, s.q)) === 1) sale.purchase_price_amount = s.price
    await emit('sales_history', sale, key)
    if (s.q)
      await link('sales_history_has_source_http_request', key, 'source_http_request_count' + i)

    await link('property_has_sales_history', 'property', key)
    if (s.book || s.page) {
      const deed = 'deed_' + i
      await emit(
        'deed',
        { ...(s.book ? { book: s.book } : {}), ...(s.page ? { page: s.page } : {}) },
        deed,
      )
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file')
    }
  }
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (r) =>
        r.length < 4 ||
        r[0].join() !== r.at(-1).join() ||
        r.some(([x, y]) => !(x > -87.41 && x < -86.76 && y > 35.38 && y < 35.87)),
    )
  )
    throw invalidSourceRecord;
  await emit('parcel', { parcel_identifier: p.GISLINK })
  await link('property_has_parcel', 'property', 'parcel')
  // ArcGIS polygons use clockwise exteriors. Preserve every exterior as
  // its own geometry. An interior ring cannot be represented as a parcel.
  const clockwise = (ring) => {
    const [x0, y0] = ring[0]
    let twiceArea = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [nx, ny] = ring[i]
      twiceArea += (x - x0) * (ny - y0) - (nx - x0) * (y - y0)
    }
    return twiceArea < 0
  }
  if (rings.every(clockwise)) {
    for (const [index, ring] of rings.entries()) {
      const name = 'geometry_' + index
      await emit(
        'geometry',
        { polygon: ring.map(([longitude, latitude]) => ({ latitude, longitude })) },
        name,
      )
      await link('parcel_has_geometry', 'parcel', name)
    }
  }
  const acres = p.CAMADEEDAC || p.CAMACALCAC || p.CALC_ACRE
  if (Number.isFinite(acres) && acres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: Math.round(acres * 43560),
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lot.lot_size_acre = acres
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isInteger(p.BLDGS) && p.BLDGS > 0) {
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
    structure.number_of_buildings = p.BLDGS

    if (p.BLDGS === 1 && p.STORIES > 0) structure.number_of_stories = p.STORIES
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = {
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
  }

  const [water, sewer] = clean(p.WATERSEWER).replace(/^\d+ /, '').split('/')
  utility.water_source_type = { PUBLIC: 'Public', WELL: 'Well' }[water] ?? null
  utility.sewer_type = { PUBLIC: 'Public', SEPTIC: 'Septic' }[sewer] ?? null
  if (/^\d+ PUBLIC$/.test(clean(p.ELEC))) utility.public_utility_type = 'ElectricityAvailable'
  else if (/PUBLIC - NATURAL GAS/.test(clean(p.GAS)))
    utility.public_utility_type = 'NaturalGasAvailable'
  if (utility.public_utility_type || utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  // Do not supply a surname for an incomplete spouse continuation.
  const names = [clean(p.OWNER).split(/ (?:&|ET ?(?:UX|VIR|AL)\b)/)[0], clean(p.OWNER2)]
  // A continuation before an explicit attention line can finish a partnership name.
  if (/(?:&|ET ?(?:UX|VIR|AL))$/.test(clean(p.OWNER))) names.pop()
  const continuation = /^([IVX]+) ATTN:/.exec(names[1])
  const parties =
    continuation && / LIMITED PARTNERSHIP$/.test(names[0])
      ? [['company', { name: names[0] + ' ' + continuation[1], sunbiz_document_number: null }]]
      : [...new Set(names)].map(owner).filter(Boolean)
  if (parties.length) {
    let mail
    if (
      /^[A-Z]{2}$/.test(clean(p.STATE)) &&
      /^\d{5}(?:-\d{4})?$/.test(clean(p.ZIP)) &&
      clean(p.MAILCITY)
    ) {
      try {
        mail = siteOf({ street: p.MAILADDR, city: p.MAILCITY, state: p.STATE, zip: clean(p.ZIP) })
        delete mail.county_name
      } catch {}
    }
    if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
    for (const [i, [type, value]] of parties.entries()) {
      const key = type + '_' + i
      await emit(type, value, key)
      await link(type + '_has_property', key, 'property')
      if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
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
