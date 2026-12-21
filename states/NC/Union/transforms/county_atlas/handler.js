const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const endpoint =
  'https://atlas.unioncountync.gov/server/rest/services/OperationalLayers/MapServer/215/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (!parcelPattern.test(id) || p?.PID !== id || p.ACCTNO !== id)
    throw invalidSourceRecord;
  // CURR_* and JAN1_* describe owner addresses. Only PHYSSTRADD is situs.
  return { p, address: street(p.PHYSSTRADD) }
}

function context({ input, writeJson, writeRelationship }) {
  const list = input.captures.captures
  if (list?.length !== 1 || list[0].name !== 'parcel' || list[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = list[0].request
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  async function property(data, address, fileName) {
    await writeJson('source_http_request', request)
    const route = /^(?:(?:US|NC) )?HWY (\d+[A-Z]?)$/.exec(address.street_name)
    if (route) address.route_number = route[1]
    await put('normalized_address', address)
    await put('property', data)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      township: null,
      range: null,
      section: null,
      block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
      lot: /(?:^#|\bLOT )([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
    })
    await link('property_has_location', 'property', 'location')
    if (fileName) {
      await put('file', {
        name: fileName,
        original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
      })
      await link('property_has_file', 'property', 'file')
    }
  }
  return { request, verify, link, put, property }
}

function transfers(p) {
  const results = []
  for (const i of [1, 2, 3]) {
    const get = (k) => p['s' + i + '_' + k]
    const [y, m, d, stamp, price, type, book, page] = [
      'SALE_YEAR',
      'SALE_MTH',
      'SALE_DAY',
      'SALEDATE',
      'SALESAMT',
      'DEEDTYPE',
      'DEED_BOOK',
      'DEED_PAGE',
    ].map(get)
    if (!y && !m && !d && !stamp && !price && !clean(book) && !clean(page) && !clean(type)) continue
    if ([y, m, d].some((v) => !Number.isInteger(v)) || !Number.isInteger(stamp))
      throw Error('Incomplete sale date')
    const date = [y, String(m).padStart(2, '0'), String(d).padStart(2, '0')].join('-')
    const ms = Date.UTC(y, m - 1, d)
    // The first sale timestamp uses next midnight UTC for the local calendar day.
    // Earlier slots use same-day UTC. Keep the explicit sale calendar fields.
    if (
      new Date(ms).toISOString().slice(0, 10) !== date ||
      (stamp !== ms && !(i === 1 && stamp === ms + 86400000))
    )
      throw invalidSourceRecord;
    if (date <= '1900-01-01' || /^(?:DEATH|PLAT|DT|DOT)$/.test(clean(type))) continue
    const sale = { ownership_transfer_date: date }
    if (price != null && (!Number.isFinite(price) || price < 0)) throw invalidSourceRecord;
    if (price > 0) sale.purchase_price_amount = price
    const deed = {}
    if (clean(book)) deed.book = clean(book)
    if (clean(page)) deed.page = clean(page)
    const deedType = { WD: 'Warranty Deed', QCD: 'Quitclaim Deed', SWD: 'Special Warranty Deed' }[
      clean(type)
    ]
    if (deedType) deed.deed_type = deedType
    if (book && page && results.some((t) => t.deed.book === deed.book && t.deed.page === deed.page))
      throw invalidSourceRecord;
    if (
      results.some(
        (t) =>
          t.sale.ownership_transfer_date === date &&
          JSON.stringify(t.deed) === JSON.stringify(deed),
      )
    )
      throw invalidSourceRecord;
    results.push({ sale, deed, grantors: [get('grantor'), get('grantor2')] })
  }
  return results.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}
async function atlas(helpers, fileName) {
  const ctx = context(helpers)
  const { request, verify, property } = ctx
  const q = request.multiValueQueryString
  const id = /^PID='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1]
  if (request.url !== endpoint || q?.where?.length !== 1 || q?.outFields?.[0] !== '*' || !id)
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, address } = parcel(data, id)
  const manufactured = clean(p.STRUCTTYPE) === 'MANUFACTURED HOUSING'
  const value = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.LEGDESC_1) || null,
    property_type: manufactured
      ? 'ManufacturedHome'
      : p.YEARBLT > 0 || clean(p.STRUCTTYPE)
        ? 'Building'
        : 'LandParcel',
  }
  if (manufactured)
    value.structure_form = /DOUBLE WIDE/i.test(p.STRUCTSTYLE)
      ? 'ManufacturedHousingMultiWide'
      : /SINGLE WIDE/i.test(p.STRUCTSTYLE)
        ? 'ManufacturedHousingSingleWide'
        : 'ManufacturedHousing'
  if (p.YEARBLT >= 1600 && p.YEARBLT <= p.parcel_year && p.MULSTR === 'NO')
    value.property_structure_built_year = p.YEARBLT
  if (value.property_type !== 'LandParcel') value.build_status = 'Improved'
  const use = { RES: 'Residential', FARM: 'Agricultural', COM: 'Commercial', IND: 'Industrial' }[
    clean(p.property_use)
  ]
  if (use) value.property_usage_type = use
  if (clean(p.subdivision)) value.subdivision = clean(p.subdivision)
  await property(value, address, fileName)
  return { ...ctx, p, data, rows: transfers(p) }
}

function owner(raw) {
  const v = clean(raw).replace(/ W\/ROS$/, '')
  if (!v || missing.test(v)) return
  if (/\b(?:LLC|INC|CORPORATION|CORP|LLP|LP|LTD|COMPANY|BANK|ASSOCIATION)\b/.test(v))
    return ['company', { name: v, sunbiz_document_number: null }]
  if (
    /\b(?:ET AL|TRUST|ESTATE|TRUSTEES?|HEIRS|TRS|COUNTY|CHURCH|FAMILY|REVOCABLE|LIVING)\b/.test(v)
  )
    return
  const parts = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?(?: (JR|SR|III|IV|II))?$/.exec(v)
  if (!parts) return
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase())
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
  const end = parts[4] || (suffix[parts[3]] ? parts[3] : null)
  return [
    'person',
    {
      first_name: title(parts[2]),
      last_name: title(parts[1]),
      middle_name: parts[3] && parts[3] !== end ? title(parts[3]) : null,
      suffix_name: suffix[end] ?? null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
async function mapPreparedRecord(helpers) {
  const { p, data, rows, link, put } = await atlas(helpers)
  await put('parcel', { parcel_identifier: p.PID })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const points = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      points[0][0] !== points.at(-1)[0] ||
      points[0][1] !== points.at(-1)[1] ||
      points.some(
        ([x, y]) =>
          !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
      )
    )
      throw Error('Invalid parcel polygon')
    await put('geometry', {
      polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.gross_acres > 0 ? p.gross_acres : p.mapped_acres
  if (Number.isFinite(acres) && acres > 0) {
    await put('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    await link('property_has_lot', 'property', 'lot')
  }
  if (p.MULSTR === 'NO' && p.YEARBLT > 0) {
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
    structure.number_of_buildings = 1
    await put('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  let i = 0
  for (const raw of new Set([p.CURR_NAME1, p.CURR_NAME2])) {
    const party = owner(raw)
    if (!party) continue
    const [type, value] = party
    const name = await put(type, value, type + '_' + ++i)
    await link(type + '_has_property', name, 'property')
  }
  // Land and improvement zeros can be placeholders even with a positive total.
  if (Number.isInteger(p.parcel_year) && p.parcel_year > 1900 && p.FMV_TOTAL > 0) {
    const tax = {
      tax_year: p.parcel_year,
      property_market_value_amount: p.FMV_TOTAL,
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    if (
      Number.isFinite(p.FMV_LAND) &&
      Number.isFinite(p.FMV_IMPRV) &&
      p.FMV_LAND >= 0 &&
      p.FMV_IMPRV >= 0 &&
      p.FMV_LAND + p.FMV_IMPRV === p.FMV_TOTAL
    ) {
      tax.property_building_amount = p.FMV_IMPRV
      tax.property_land_amount = p.FMV_LAND
    }
    await put('tax', tax)
    await link('property_has_tax', 'property', 'tax')
    if (clean(p.TAX_DISTRI)) {
      await put('tax_jurisdiction', {
        jurisdiction_name: clean(p.TAX_DISTRI),
        jurisdiction_type: null,
      })
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
    }
  }
  for (const [n, { sale, deed, grantors }] of rows.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + n)
    await link('property_has_sales_history', 'property', key)
    if (Object.keys(deed).length) {
      const doc = await put('deed', deed, 'deed_' + n)
      await link('sales_history_has_deed', key, doc)
    }
    for (const raw of new Set(grantors)) {
      const party = owner(raw)
      if (!party) continue
      const [type, value] = party
      const name = await put(type, value, type + '_' + ++i)
      await link('sales_history_has_' + type, key, name)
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
