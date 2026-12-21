const layer =
  'https://services5.arcgis.com/A5C0MR9xfkxVRwat/arcgis/rest/services/Parcel_Data/FeatureServer/1/query'
const parcel = /^\d{3}[A-Z]{0,2}(?:-[A-Z0-9]{1,3})?-\d{3}\.\d{2}-(?:[A-Z0-9]+-)?[A-Z0-9]+$/
function check(data, id) {
  const p = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !p ||
    !parcel.test(id) ||
    p.ParcelID !== id ||
    p.COUNTY !== '075' ||
    p.COUNTYID !== 75 ||
    !p.UserAccount ||
    p.UserAccount !== p.CAMAACCT ||
    !p.GISKEY ||
    p.GISKEY !== p.GISLINK ||
    !p.FormattedLocation
  )
    throw invalidSourceRecord;
  return p
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID|MULTIPLE|VARIOUS|REDACTED|WITHHELD|PENDING|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TO BE DETERMINED|UNK|UNLISTED|UNSPECIFIED|NOT PROVIDED|P\.?\s*O\.? BOX)\b/
function address(street, unit, city, zip, state = 'TN', county = 'Rutherford') {
  const suffixes = {
    DR: 'Dr',
    DRIVE: 'Dr',
    RD: 'Rd',
    ROAD: 'Rd',
    ST: 'St',
    STREET: 'St',
    LN: 'Ln',
    LANE: 'Ln',
    CT: 'Ct',
    COURT: 'Ct',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    PL: 'Pl',
    PLACE: 'Pl',
    CV: 'Cv',
    COVE: 'Cv',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    WAY: 'Way',
    PIKE: 'Pike',
    TER: 'Ter',
    TERRACE: 'Ter',
    TRL: 'Trl',
    TRAIL: 'Trl',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    PT: 'Pt',
    POINT: 'Pt',
    SQ: 'Sq',
    SQUARE: 'Sq',
    XING: 'Xing',
    CROSSING: 'Xing',
    WALK: 'Walk',
    LOOP: 'Loop',
    RUN: 'Run',
    PLZ: 'Plz',
    PLAZA: 'Plz',
    PASS: 'Pass',
    PATH: 'Path',
    RDG: 'Rdg',
    RIDGE: 'Rdg',
    BND: 'Bnd',
    BEND: 'Bnd',
    TRCE: 'Trce',
    TRACE: 'Trce',
  }
  if ([street, city, unit].some((v) => placeholder.test(clean(v)))) throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift(),
    direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^[0-9]+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !/[A-Z0-9]/.test(parts.join('')) ||
    parts.some(
      (p) => direction.test(p) || !/^[-A-Z0-9']+$/.test(p) || /^(?:UNIT|SUITE|STE|APT|BLDG)$/.test(p),
    ) ||
    (unit && (!/^[A-Z0-9]+$/.test(unit) || /^0+$/.test(unit))) ||
    (city !== null && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip !== null && (!postal || /^(00000|99999)$/.test(postal[1]))) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: city,
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function saleAmount(value, description) {
  if (value == null || value === 0) return {}
  if (!Number.isFinite(value) || value < 0) throw Error('Invalid sale price')
  if (
    /\b(?:MULTI(?:PLE)?[ -]?(?:PAR|LOT|PROP)|MULTI\b|PACKAGE|BULK|COMBINED|OTHER PARCEL|LOTS\b|PARCELS\b|INCLUDES? (?:LOT|PARCEL))/i.test(
      description,
    )
  )
    return {}
  return { purchase_price_amount: value }
}
function site(line, city, zip, unit = '') {
  const m = /^(.+?)(?:,?\s+(?:UNIT |STE |APT |SUITE |#\s*)([A-Z0-9]+))?$/.exec(line)
  if (!m || !city || !zip || (unit && m[2] !== unit)) throw invalidSourceRecord;
  return address(m[1], m[2], city, zip)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^ParcelID='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.url !== layer ||
    req.method !== 'GET' ||
    q?.where?.length !== 1 ||
    q.outSR?.[0] !== '4326' ||
    !id
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const p = check(data, id)
  const line = clean(p.FormattedLocation)
  const situs = site(line, clean(p.LocationCity), clean(p.LocationZip), clean(p.UNIT))
  const street = [clean(p.STREETNO) + clean(p.STREETALP), p.STREETDIR, p.STREETNAME, p.STREETSUF]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  if (
    !p.STREETNO ||
    !p.STREETNAME ||
    street !== line.replace(/,?\s+(?:UNIT |STE |APT |SUITE |#\s*)[A-Z0-9]+$/, '') ||
    (clean(p.STREETADDRESS) && clean(p.STREETADDRESS) !== line) ||
    (clean(p.CITY) && clean(p.CITY) !== situs.city_name) ||
    (clean(p.ZIP) && clean(p.ZIP) !== situs.postal_code) ||
    (clean(p.Lot_1) && clean(p.LOT) && clean(p.Lot_1) !== clean(p.LOT))
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function entity(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  if (input.capture_documents?.parcel)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.parcel,
    )
  await entity('normalized_address', situs)
  const type = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADPLEX: '4Units',
    APARTMENT: 'Apartment',
    TOWNHOUSE: 'Townhouse',
    CONDOMINIUM: 'Condominium',
    'MOBILE HOME': 'MobileHome',
  }[clean(p.BuildingTypeDescription)]
  const usage = clean(p.AccountType).split(' - ')[1]
  const property = {
    parcel_identifier: id,
    property_type: type ?? 'LandParcel',
    property_legal_description_text: null,
    subdivision: clean(p.SUBDIVISION) || null,
    zoning: clean(p.ZONING) || null,
  }
  if (['RESIDENTIAL', 'AGRICULTURAL', 'COMMERCIAL', 'INDUSTRIAL'].includes(usage))
    property.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
  if (p.ImprovedStatus === 'Improved - Improved') property.build_status = 'Improved'
  if (p.YearBuilt >= 1700 && p.YearBuilt <= p.YearID) property.property_structure_built_year = p.YearBuilt
  if (usage === 'RESIDENTIAL' && type && p.TotalFinishedArea > 0)
    property.livable_floor_area = String(p.TotalFinishedArea)
  await entity('property', property)
  await entity('parcel', { parcel_identifier: id })
  await entity('location', {
    lot: clean(p.LOT) || clean(p.Lot_1) || null,
    block: clean(p.Block) || null,
    section: null,
    township: null,
    range: null,
  })
  for (const [type, target] of [
    ['address', 'normalized_address'],
    ['parcel', 'parcel'],
    ['location', 'location'],
  ])
    await link('property_has_' + type, 'property', target)
  const acres = p.DEEDACRES > 0 ? p.DEEDACRES : p.CALCACRES
  if (acres > 0 || p.DIMFRONT > 0 || p.DIMSIDE > 0) {
    const lot = {
      lot_length_feet: p.DIMFRONT > 0 ? Math.round(p.DIMFRONT) : null,
      lot_width_feet: p.DIMSIDE > 0 ? Math.round(p.DIMSIDE) : null,
      lot_area_sqft: null,
      lot_type: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    if (acres > 0)
      Object.assign(lot, {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      })
    await entity('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
    if (
      data.spatialReference?.wkid !== 4326 ||
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
      polygon.some(
        (v) =>
          !Number.isFinite(v.longitude) ||
          !Number.isFinite(v.latitude) ||
          v.latitude < 35 ||
          v.latitude > 37 ||
          v.longitude < -87 ||
          v.longitude > -86,
      )
    )
      throw invalidSourceRecord;
    await entity('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (/^\d+(?:\.\d+)?$/.test(p.StoryHeight) && Number(p.StoryHeight) > 0) {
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
      number_of_stories: Number(p.StoryHeight),
    }
    await entity('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // YearID describes the CAMA extract. TAXYEAR is not populated on the parcel join.
  if (p.SaleDate == null) return
  if (!Number.isSafeInteger(p.SaleDate)) throw Error('Invalid sale timestamp')
  const date = new Date(p.SaleDate).toISOString().slice(0, 10)
  if (
    date < '1800-01-01' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(date) ||
    Number(date.slice(0, 4)) > p.YearID
  )
    throw invalidSourceRecord;
  await entity('sales_history', {
    ownership_transfer_date: date,
    ...saleAmount(p.SalePrice, [p.COMMENTS, p.LegalReference, p.LOT, p.NALCode].join(' ')),
  })
  await link('property_has_sales_history', 'property', 'sales_history')
  const deed = /^(\d+)[ -]+(\d+)$/.exec(clean(p.LegalReference))
  if (deed) {
    await entity('deed', { book: deed[1], page: deed[2] })
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  // Grantees are recorded surname first. Do not invent surnames for spouses,
  // or turn a trustee or a trust into an individual or corporation.
  const buyer = clean(p.Grantee)
  const company =
    /\b(?:LLC|INC|LP|LLP|CORP|COMPANY|LTD)\.?$/.test(buyer) && !/[&;]|\b(?:TRUSTEE|ET AL)\b/.test(buyer)
  const party = company ? 'company' : 'person'
  let owner
  if (company) owner = { name: buyer, sunbiz_document_number: null }
  else {
    const pieces = buyer.split(/ ETUX | ET UX /)[0].split(' ')
    if (
      ![2, 3].includes(pieces.length) ||
      !pieces.every((n) => /^[A-Z]+$/.test(n)) ||
      /\b(?:TRUST|TRUSTEE|ESTATE|PROPERTIES|HOMES|FAMILY|BANK|PARTNERS|CITY|COUNTY|ET|ETAL|JR|SR|II|III|IV|LLC|INC|CORP|ASSOCIATES|INVESTMENTS|CHURCH|UNKNOWN)\b/.test(
        buyer,
      )
    )
      return
    const title = (s) => s[0] + s.slice(1).toLowerCase()
    owner = {
      last_name: title(pieces[0]),
      first_name: title(pieces[1]),
      middle_name: pieces[2] ? title(pieces[2]) : null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  await entity(party, owner)
  await link('sales_history_has_' + party, 'sales_history', party)
  const current = clean(p.Owner1).split(/ ETUX\b| ET UX\b/)[0]
  if (current !== buyer.split(/ ETUX\b| ET UX\b/)[0]) return
  await link(party + '_has_property', party, 'property')
  if (clean(p.MailingAddress2) || !clean(p.MailingZipCode) || !clean(p.MailingCity)) return
  let mail
  try {
    mail = address(
      clean(p.MailingAddress),
      null,
      clean(p.MailingCity),
      clean(p.MailingZipCode),
      clean(p.MailingState),
      null,
    )
  } catch {
    return
  }
  await entity('normalized_address', mail, 'normalized_address_mailing')
  await link(party + '_has_mailing_address', party, 'normalized_address_mailing')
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
