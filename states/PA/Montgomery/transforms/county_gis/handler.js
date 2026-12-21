// Montgomery County, Pennsylvania. Personal noncommercial use only.
// https://propertyrecords.montcopa.org/pt/Forms/HtmlFrame.aspx?mode=content/search/disclaimers/SearchDisclaimer.htm
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, why) {
  if (!ok) throw Error(why)
}
function validate(id) {
  check(
    typeof id === 'string' && /^(?!00|99)\d{12}$/.test(id),
    'Expected a 12-digit Montgomery parcel_id string',
  )
}
function address(line, zip = '') {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 .'-]+?)(?: (?:APT |UNIT |STE |#)([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  check(
    m &&
      !/^9{4,}/.test(m[1]) &&
      !/\b(?:NA|N A|UNK|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|NO NAME|NO STREET|MISSING|UNDEFINED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|ADDRESS|REDACTED|TEST|WITHHELD|BOX|AND|OR|X+)\b/.test(
        line,
      ),
    'Invalid property location',
  )
  const [, number, road, unit] = m,
    words = road.split(' ')
  const dir = (x) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix =
    'Ave St Rd Dr Ct Cir Ln Way Ter Blvd Pl Sq Pike Hwy Pkwy Trl Aly Path Run Row Walk Plz Loop Xing Mews'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1))
  check(suffix, 'Unrecognized street suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|RD|AVE|STREET|DR|LN|CT|\d+)\b/.test(name) &&
      !words.some(dir) &&
      !/^0+$/.test(unit),
    'Ambiguous street or unit',
  )
  check(!zip || /^1[89]\d{3}(?:-\d{4})?$/.test(zip), 'Invalid situs ZIP')
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Montgomery',
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
const url = 'https://gis.montcopa.org/arcgis/rest/services/Parcels/GIS_BOA_LAND/MapServer/0/query'
const query = (id) => ({
  where: ["PARCEL_NUMBER='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(data, id) {
  validate(id)
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one complete BOA row',
  )
  const r = data.features[0].attributes
  check(
    typeof r.PARCEL_NUMBER === 'string' &&
      clean(r.PARCEL_NUMBER) === id &&
      r.PARCEL === id &&
      clean(r.MUNI_CODE) === id.slice(0, 2),
    'Conflicting BOA parcel',
  )
  check(clean(r.CLASS) === 'R' && clean(r.LAND_USE) === '1101', 'Expected single family')
  const parts = [
    'LOC_NO',
    'LOC_ADD',
    'LOC_DIR',
    'LOC_STR',
    'LOC_SUF',
    'LOC_SUF2',
    'LOC_UNITDESC',
    'LOC_UNITNO',
    'LOCATION1',
    'LOCATION2',
    'LOC_ZIP1_ZIP2',
  ]
  check(
    parts.every((k) => Object.hasOwn(r, k)) &&
      Number.isSafeInteger(r.LOC_NO) &&
      r.LOC_NO > 0 &&
      !clean(r.LOC_ADD) &&
      !clean(r.LOCATION2),
    'Incomplete or ambiguous BOA situs',
  )
  const line = clean(r.LOCATION1),
    unit = clean(r.LOC_UNITNO),
    kind = clean(r.LOC_UNITDESC)
  check(
    !!kind === !!unit &&
      line === clean([r.LOC_NO, r.LOC_DIR, r.LOC_STR, r.LOC_SUF, r.LOC_SUF2, kind, unit].join(' ')),
    'Disagreeing address components',
  )
  // UNIT is a tax-map subidentifier. Only LOC_UNITNO describes the property unit.
  const site = address(line, clean(r.LOC_ZIP1_ZIP2))
  check(
    site.street_name === clean(r.LOC_STR) &&
      site.street_suffix_type.toUpperCase() === clean(r.LOC_SUF) &&
      (site.unit_identifier || '') === unit &&
      (site.street_pre_directional_text || '') === clean(r.LOC_DIR) &&
      (site.street_post_directional_text || '') === clean(r.LOC_SUF2),
    'Inconsistent location',
  )
  const legal = clean([r.LEGAL1, r.LEGAL2, r.LEGAL3].join(' '))
  const book = clean(r.DEED_BOOK),
    page = clean(r.DEED_PAGE)
  for (const f of ['DEED_BOOK', 'DEED_PAGE'])
    check(
      !clean(r[f]) || (typeof r[f] === 'string' && /^[A-Z0-9.]+$/.test(clean(r[f]))),
      'Invalid deed identifier',
    )
  const countQuery =
    r.CONSIDERATION > 0 && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
      ? {
          where: ["DEED_BOOK='" + book + "' AND DEED_PAGE='" + page + "'"],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { r, site, legal, book, page, countQuery }
}
function count(data) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Number.isSafeInteger(data.count) &&
      data.count >= 1,
    'Cannot verify deed count',
  )
  return data.count
}
const blankStructure = {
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
const blankLayout = {
  space_type: null,
  space_type_index: null,
  flooring_material_type: null,
  size_square_feet: null,
  has_windows: null,
  window_design_type: null,
  window_material_type: null,
  window_treatment_type: null,
  is_finished: null,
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
  is_exterior: null,
  pool_condition: null,
  pool_surface_type: null,
  pool_water_quality: null,
}
const blankLot = {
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
}
function integer(s) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s), 'Invalid integer')
  const n = Number(String(s).replace(/,/g, ''))
  check(Number.isSafeInteger(n), 'Out-of-range integer')
  return n
}
function calendar(iso) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(iso) &&
      iso > '1900-01-01' &&
      iso !== '1970-01-01' &&
      new Date(iso).toISOString().slice(0, 10) === iso &&
      Date.parse(iso) <= Date.now(),
    'Invalid sale date',
  )
  return iso
}
function singleParcel(text) {
  return !/\b(?:MULTI[ -]?(?:PLE[ -]?)?(?:PARCELS?|LOTS?)|(?:[2-9]|\d{2,}|TWO|THREE|FOUR|SEVERAL|OTHER|ADDITIONAL) PARCELS?|BULK|BUNDLE|ET AL PARCELS|PACKAGE SALE|WITH (?:PARCEL|PIN)|INCLUDES (?:PARCEL|PIN)|COMBINED SALE|PORTFOLIO)\b/i.test(
    text,
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function add(type, key, data, ...sources) {
    await writeJson(key, data)
    for (const name of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  async function evidence(key, q) {
    const found = caps.filter((c) => c.name === key),
      req = found[0]?.request,
      actual = req?.multiValueQueryString
    check(
      found.length === 1 &&
        req?.url === url &&
        req.method === 'GET' &&
        Object.keys(req).length === 3 &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents?.[key],
      'Unexpected request ' + key,
    )
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const encoded = Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&')
    await add(
      'file',
      'file_' + key,
      { name: 'Montgomery PA ' + id + ' ' + key, original_url: url + '?' + encoded },
      key,
    )
  }
  const data = JSON.parse(await readCapture('parcel'))
  const id = clean(data.features?.[0]?.attributes?.PARCEL_NUMBER)
  const { r, site, legal, book, page, countQuery } = parcel(data, id)
  check(caps.length === (countQuery ? 2 : 1), 'Unexpected GIS evidence')
  await evidence('parcel', query(id))
  const lotId = clean(r.LOT_NO),
    block = clean(r.BLOCK),
    source = 'parcel',
    propertySources = [source]
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Conflicting input identifiers',
  )
  check(
    !/\b(?:CONFIDENTIAL|NOT PROVIDED|ADDRESS UNKNOWN|PROTECTED)\b/.test(site.street_name),
    'Nonpublic or placeholder address',
  )
  check(
    !/\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal) || site.unit_identifier,
    'Missing unit',
  )
  for (const m of legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g))
    check(m[1] === site.unit_identifier, 'Conflicting unit')
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  if (clean(r.ZONING)) property.zoning = clean(r.ZONING)
  if (clean(r.SUBDIVISION)) property.subdivision = clean(r.SUBDIVISION)
  const built = integer(clean(r.YEAR_BUILT)),
    units = integer(clean(r.LIV_UNITS)),
    sqft = integer(r.SFLA),
    stories = Number(clean(r.STORIES)),
    buildingSource = source
  const [rooms, beds, baths, half] = [r.RM_TOT, r.BEDROOMS, r.BATHS, r.HALF_BATHS].map((v) =>
    integer(clean(v) || '0'),
  )
  const basement = r.FINBSMT_SF,
    area = integer(r.LAND_SF)
  const owners = [r.OWN1, r.OWN2].map(clean).filter(Boolean),
    mail = [r.ADDR1, r.ADDR2, r.ADDR3].map(clean).filter(Boolean)
  check(
    built > 1700 &&
      built <= new Date().getUTCFullYear() &&
      units === 1 &&
      sqft > 0 &&
      area > 0 &&
      stories > 0 &&
      stories <= 10 &&
      beds <= rooms &&
      Math.max(beds, baths, half) <= 40,
    'Unexpected dwelling',
  )
  Object.assign(property, {
    build_status: 'Improved',
    property_structure_built_year: built,
    number_of_units: units,
  })
  await add('parcel', 'parcel', { parcel_identifier: id }, source)
  await add('property', 'property', property, ...propertySources)
  await add('normalized_address', 'normalized_address', site, source)
  await link('property_has_address', 'property', 'normalized_address')
  {
    await add(
      'location',
      'location',
      { block: block || null, lot: lotId || null, township: null, range: null, section: null },
      ...propertySources,
    )
    await link('property_has_location', 'property', 'location')
  }
  await link('property_has_parcel', 'property', 'parcel')
  const lotFacts = {
    ...blankLot,
    lot_area_sqft: area,
    lot_size_acre: area / 43560,
    lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
  }
  await add('lot', 'lot', lotFacts, source)
  await link('property_has_lot', 'property', 'lot')
  const structure = { ...blankStructure, number_of_stories: stories }
  if (Number(clean(basement)) > 0) structure.finished_basement_area = integer(basement)

  await add('structure', 'structure', structure, buildingSource)
  await link('property_has_structure', 'property', 'structure')
  async function space(key, space_type, index, extra = {}) {
    await add(
      'layout',
      key,
      {
        ...blankLayout,
        space_type,
        space_type_index: String(index),
        is_finished: true,
        is_exterior: false,
        ...extra,
      },
      buildingSource,
    )
    await link('property_has_layout', 'property', key)
    if (key === 'layout_building') await link('layout_has_structure', key, 'structure')
    else await link('layout_has_layout', 'layout_building', key)
  }
  await space('layout_building', 'Building', 1, { built_year: built, livable_area_sq_ft: sqft })
  for (const [kind, label, num] of [
    ['bed', 'Bedroom', beds],
    ['bath', 'Full Bathroom', baths],
    ['half', 'Half Bathroom / Powder Room', half],
  ]) {
    for (let j = 1; j <= num; j++) await space('layout_' + kind + '_' + j, label, j)
  }
  // Only explicit companies and simple surname-first people. Do not complete shared surnames.
  function party(value) {
    if (!value) return
    if (
      /\b(?:LLC|INC|CORP|LTD|LLP|LP|CORPORATION)\.?$/.test(value) &&
      !/[&/]|\b(?:TRUST|ET AL)\b/.test(value)
    )
      return ['company', { name: value, sunbiz_document_number: null }]
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/.exec(value)
    if (
      !person ||
      /\b(?:TRUST|ESTATE|PROPERTIES|BANK|ASSOC|FUND|HOLDINGS|REALTY|ASSOCIATES|ET AL|PARTNERS|INVESTMENTS|UNKNOWN|COUNTY|TOWNSHIP|DISTRICT|HOMES|LLC|INC)\b/.test(
        value,
      )
    )
      return
    const title = (v) => v[0] + v.slice(1).toLowerCase()
    return [
      'person',
      {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: person[3] || null,
        suffix_name: null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }
  let hasMail = false
  for (const [j, name] of owners.entries()) {
    const person = party(name)
    if (!person) continue
    const [type, info] = person,
      key = type + '_owner_' + j
    await add(type, key, info, source)
    await link(type + '_has_property', key, 'property')
    // Mailing fields are kept separate even if the street text repeats.
    const place = mail.length === 2 && /^([A-Z][A-Z '-]+) PA (1[89]\d{3}(?:-\d{4})?)$/.exec(mail[1])
    if (place) {
      let mailing
      try {
        mailing = address(mail[0], place[2])
      } catch {
        continue
      }
      mailing.city_name = place[1]
      delete mailing.county_name
      if (!hasMail) await add('normalized_address', 'normalized_address_mail', mailing, source)
      hasMail = true
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  const raw = clean(r.SALE_DATE)
  check(/^\d\d\/\d\d\/\d{4}$/.test(raw), 'Missing sale date')
  const iso = calendar(raw.slice(6) + '-' + raw.slice(0, 2) + '-' + raw.slice(3, 5))
  check(Date.parse(iso) === r.SALE_DATE_1, 'Inconsistent transfer dates')
  const facts = { ownership_transfer_date: iso }
  const salesKey = source,
    saleSources = [source]
  check(
    r.CONSIDERATION == null || (Number.isSafeInteger(r.CONSIDERATION) && r.CONSIDERATION >= 0),
    'Invalid consideration',
  )
  if (countQuery) {
    await evidence('deedcount', countQuery)
    saleSources.push('deedcount')
    if (count(JSON.parse(await readCapture('deedcount'))) === 1 && singleParcel(legal))
      facts.purchase_price_amount = r.CONSIDERATION
  }
  const sales = [{ facts, book, page }]

  for (const [i, sale] of sales.entries()) {
    const key = 'sales_history_' + i
    await add('sales_history', key, sale.facts, ...saleSources)
    await link('property_has_sales_history', 'property', key)
    if (sale.book && sale.page && !/^0+$/.test(sale.book) && !/^0+$/.test(sale.page)) {
      const deed = 'deed_' + i
      await add('deed', deed, { book: sale.book, page: sale.page }, salesKey)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file_' + salesKey)
    }
  }
  for (const c of caps) await link('property_has_file', 'property', 'file_' + c.name)
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
