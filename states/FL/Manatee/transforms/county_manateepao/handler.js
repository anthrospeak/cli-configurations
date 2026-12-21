import { load } from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const base = 'https://www.manateepao.gov/wp-content/themes/frontier-child/models/pao-model-'

function situs(raw, state = 'FL') {
  const m = clean(raw)
    .toUpperCase()
    .match(/^(\d+[A-Z]?) ([^,]+),\s*([A-Z '-]+),\s*([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/)
  if (
    !m ||
    m[4] !== state ||
    /^0+[A-Z]?$/.test(m[1]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|REDACTED|CONFIDENTIAL|VACANT|UNNAMED|NONE|TBD|NULL|N\/A|NO ADDRESS|NOT ASSIGNED|P\.? ?O\.? BOX)\b/.test(
      m[2] + ' ' + m[3],
    ) ||
    /[;&/]|^[-. ]+$/.test(m[2]) ||
    !/[A-Z]/.test(m[3]) ||
    /^(00000|99999)$/.test(m[5])
  )
    throw invalidSourceRecord;
  const [, number, street, city, , zip, plus] = m
  const unit = street.match(/ (?:#|UNIT |APT |STE |SUITE )([A-Z0-9-]+)$/)
  const tokens = street.replace(unit?.[0] || '', '').split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    tokens.length > 1 &&
    /^(?:ST|AVE|BLVD|RD|DR|PL|LN|TER|CT|TRL|CIR|PKWY|PLZ|HWY|CV|LOOP|WAY|RUN|SQ|PATH|PT|EXPY)$/.test(
      tokens.at(-1),
    )
      ? tokens.pop()
      : null
  if (
    !tokens.length ||
    tokens.some((w) => direction.test(w) || /^(?:#.*|UNIT|STE|APT|SUITE)$/.test(w))
  )
    throw invalidSourceRecord;
  const name = tokens.join(' ')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit?.[1] || null,
    route_number: name.match(/^(?:SR|US|CR) (\d+)$/)?.[1] || null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    county_name: 'Manatee',
    state_code: state,
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const names = input.captures.captures.map((c) => c.name).sort()
  if (names.join(',') !== 'buildings,features,land,owner,sales')
    throw invalidSourceRecord;
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  async function emit(type, name, data, evidence = 'owner') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source(evidence))
  }
  const html = await readCapture('owner')
  const $ = load(html)
  $('script,.modal,.pao-sr-only,.modal-copy').remove()
  const fields = {}
  $('.row.no-gutters').each((_, row) => {
    const cells = $(row).children('div')
    const label = clean(cells.eq(0).text())
    if (!label) return
    if (Object.prototype.hasOwnProperty.call(fields, label))
      throw Error('Multiple appraiser fields: ' + label)
    fields[label] = clean(cells.eq(1).text())
  })
  const id = fields['Parcel ID:']
  if (
    !/^\d{5,12}$/.test(id) ||
    request('owner')?.method !== 'POST' ||
    request('owner')?.url !== base + 'owner.php' ||
    request('owner').body !==
      'data=' +
        encodeURIComponent(
          JSON.stringify({ parid: id, ownerType: '', parcel_type: 'real_property' }),
        )
  )
    throw invalidSourceRecord;
  const address = situs(fields['Situs Address:'])
  for (const { name, request: r } of input.captures.captures) {
    await writeJson(source(name), r)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
  }
  await emit('normalized_address', 'normalized_address', address)
  async function table(name, required) {
    const r = request(name)
    if (
      r?.method !== 'GET' ||
      Object.keys(r.multiValueQueryString ?? {}).join() !== 'parid' ||
      r?.url !== base + name + '.php' ||
      JSON.stringify(r.multiValueQueryString?.parid) !== JSON.stringify([id])
    )
      throw invalidSourceRecord;
    const { cols, rows } = JSON.parse(await readCapture(name))
    const titles = cols.map((c) => c.title.replace(/&nbsp;/g, ' '))
    if (new Set(titles).size !== titles.length || required.some((k) => !titles.includes(k)))
      throw Error('Unexpected columns for ' + name)
    return rows.map((row) => {
      if (row.length !== titles.length) throw invalidSourceRecord;
      return Object.fromEntries(titles.map((k, i) => [k, clean(row[i])]))
    })
  }
  function amount(v) {
    if (!v) return null
    if (!/^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Malformed amount')
    const value = v.replace(/[$,]/g, '')
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error('Invalid numeric value')
    return Number(value)
  }
  function date(v) {
    if (!v) return null
    const day = v.replace(/ \d{2}:\d{2}:\d{2}$/, '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !new Date(day).toISOString().startsWith(day))
      throw invalidSourceRecord;
    return day
  }
  const full = html.match(
    /<textarea[^>]*aria-label=['"]Download['"][^>]*>([\s\S]*?)<\/textarea>/i,
  )?.[1]
  const legal = clean(
    full ? load('<div>' + full + '</div>')('div').text() : fields['Short Description:'],
  )
    .replace(/\[Full Description\]$/, '')
    .trim()
  const pi = legal.match(/\bPI\s*#\s*([\d./]+)\s*$/i)?.[1]?.replace(/\D/g, '')
  if (pi && pi !== id) throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const units = amount(fields['Living Units:'])
  if (units !== null) property.number_of_units = units
  const buildings = await table('buildings', ['Bldg', 'Yrblt', 'Stories', 'UnRoof', 'LivBus'])
  const land = await table('land', ['Acreage', 'SqFootage', 'ActFrontage', 'Depth'])
  const features = await table('features', ['Description', 'YrBlt', 'Area', 'Units'])
  if (buildings.length) property.build_status = 'Improved'
  if (buildings.length === 1 && /^\d{4}$/.test(buildings[0].Yrblt))
    property.property_structure_built_year = Number(buildings[0].Yrblt)
  if (/VACANT COMMERCIAL/.test(fields['Land Use:'])) property.property_usage_type = 'Commercial'
  if (features.length && /W\/IMPV/.test(fields['Land Use:'])) property.build_status = 'Improved'
  if (!buildings.length && !features.length && /; VAC(?:ANT)? /.test(fields['Land Use:']))
    property.build_status = 'VacantLand'
  if (/; (?:SINGLE FAMILY|MULTI FAMILY|VACANT) RESIDENTIAL/.test(fields['Land Use:']))
    property.property_usage_type = 'Residential'
  const subdivision = /^LOT \d+[A-Z]?, (.+?) PI\s*#/i.exec(legal)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property)
  if (buildings.length)
    await link('property_has_source_http_request', 'property', source('buildings'))
  if (features.length && property.build_status)
    await link('property_has_source_http_request', 'property', source('features'))
  await link('property_has_address', 'property', 'normalized_address')
  const parts = fields['Sec/Twp/Rge:']?.split('-')
  if (parts?.length !== 3 || parts.some((part) => !part)) throw Error('Missing survey location')
  await emit('location', 'location', {
    section: parts[0],
    township: parts[1],
    range: parts[2],
    lot: /^LOT (\d+[A-Z]?)\b/i.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9]+)\b/i.exec(legal)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', 'file', {
    name: 'Manatee County Property Appraiser parcel ' + id,
    original_url: 'https://www.manateepao.gov/parcel/?parid=' + id,
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', 'parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  // The card gives parcel totals. Land rows can describe multiple assessment areas.
  const totals = fields['Land Size:']?.match(/([\d.,]+) Acres? or ([\d,]+) Square Feet/i)
  const sum = (k) => land.reduce((n, a) => n + (amount(a[k]) || 0), 0)
  if (
    totals &&
    land.length &&
    land.every((r) => r.SqFootage && r.Acreage) &&
    (Math.abs(sum('SqFootage') - amount(totals[2])) > land.length ||
      Math.abs(sum('Acreage') - amount(totals[1])) > 0.0001 * land.length)
  )
    throw invalidSourceRecord;
  const feet = totals ? amount(totals[2]) : sum('SqFootage')
  const acres = totals ? amount(totals[1]) : Number(sum('Acreage').toFixed(5))
  if (feet > 0 || acres > 0) {
    const lot = {
      ...emptyLot(),
      lot_area_sqft: feet || null,
      lot_size_acre: acres || null,
      lot_type: (feet ? feet > 10890 : acres > 0.25)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre',
    }
    if (land.length === 1) {
      const frontage = amount(land[0].ActFrontage),
        depth = amount(land[0].Depth)
      if (Number.isInteger(frontage) && frontage > 0) lot.lot_length_feet = frontage
      if (Number.isInteger(depth) && depth > 0) lot.lot_width_feet = depth
    }
    const lights = features.filter((f) => /^LIGHTING-PARKING LOT/.test(f.Description))
    if (lights.length && lights.every((f) => amount(f.Units) > 0))
      lot.site_lighting_fixture_count = lights.reduce((n, f) => n + amount(f.Units), 0)
    const paving = features.filter((f) => /^(ASPHALT|CONCRETE) PAVING$/.test(f.Description))
    if (paving.length) {
      if (paving.every((f) => f.Description === paving[0].Description))
        lot.paving_type = paving[0].Description.startsWith('ASPHALT') ? 'Asphalt' : 'Concrete'
      if (paving.every((f) => amount(f.Area) > 0 && amount(f.Units) === 1))
        lot.paving_area_sqft = paving.reduce((n, f) => n + amount(f.Area), 0)
    }
    await emit('lot', 'lot', lot)
    await link('lot_has_source_http_request', 'lot', source('land'))
    if (lights.length || paving.length)
      await link('lot_has_source_http_request', 'lot', source('features'))
    await link('property_has_lot', 'property', 'lot')
  }
  for (const [i, b] of buildings.entries()) {
    // A positive living/business area documents finished interior space.
    // A missing or zero area does not prove an unfinished layout.
    const hasInterior = amount(b.LivBus) > 0
    const layout = {
      ...emptyLayout(),
      space_type: 'Building',
      space_type_index: String(i + 1),
      is_exterior: false,
      is_finished: hasInterior,
    }
    if (/^\d+$/.test(b.Bldg)) layout.building_number = Number(b.Bldg)
    if (/^\d{4}$/.test(b.Yrblt)) layout.built_year = Number(b.Yrblt)
    layout.size_square_feet = amount(b.UnRoof)
    // The shared LivBus column can denote business area on non-residential records.
    if (b.Classification === 'RESIDENTIAL') layout.livable_area_sq_ft = amount(b.LivBus)
    const key = 'layout_' + i
    if (hasInterior) {
      await emit('layout', key, layout, 'buildings')
      await link('property_has_layout', 'property', key)
    }
    const structure = { ...emptyStructure(), number_of_stories: amount(b.Stories) }
    const walls = b['Const/ExtWall']?.split('/').at(-1)
    structure.exterior_wall_material_primary =
      {
        STUCCO: 'Stucco',
        BRICK: 'Brick',
        'CONCRETE BLOCK': 'Concrete Block',
        'VINYL SIDING': 'Vinyl Siding',
        'WOOD SIDING': 'Wood Siding',
      }[walls] || null
    structure.roof_material_type =
      {
        'SHEET METAL': 'Metal',
        METAL: 'Metal',
        TILE: 'Tile',
        SHINGLE: 'Shingle',
        'ASPHALT SHINGLE': 'Shingle',
      }[b.RoofMaterial] || null
    structure.roof_design_type =
      { HIP: 'Hip', GABLE: 'Gable', FLAT: 'Flat', SHED: 'Shed', MANSARD: 'Mansard' }[b.RoofType] ||
      null
    if (buildings.length === 1) structure.number_of_buildings = 1
    const s = 'structure_' + i
    await emit('structure', s, structure, 'buildings')
    if (hasInterior) await link('layout_has_structure', key, s)
    if (buildings.length === 1 || !hasInterior) await link('property_has_structure', 'property', s)
  }
  // Feature rows alone do not establish the required finish and interior/exterior
  // flags for an amenity layout. Keep their original descriptions in the capture.
  const owner = fields['Ownership:']
  const canonical = (s) =>
    clean(s)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
  // Current ownership links are deprecated. Retain an evidenced grantee and
  // attach the card's mailing address only when the two names match exactly.
  function mailing() {
    const parts = (fields['Mailing Address:'] || '').split(/,\s*/)
    const last = parts.pop()?.match(/^([A-Z '-]+) ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/)
    const street = parts.pop()
    if (!last || !street || !/^\d+ /.test(street)) return
    let data
    try {
      data = situs(street + ', ' + last[1] + ', ' + last[2] + ' ' + last[3], last[2])
    } catch {
      return
    }
    delete data.county_name
    return data
  }
  const parties = new Map()
  async function grantee(value, sale) {
    const person = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z]+))?$/.exec(value)
    const company = /\b(?:LLC|INC|LTD|LP|CORP|CORPORATION|LLP|BANK)\.?$/.test(value)
    if (!person && !company) return
    const type = company ? 'company' : 'person',
      key = type + '_' + value
    if (!parties.has(key)) {
      const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
      const data = company
        ? { name: value, sunbiz_document_number: null }
        : {
            first_name: title(person[2]),
            middle_name: title(person[3]),
            last_name: title(person[1]),
            birth_date: null,
            prefix_name: null,
            suffix_name: null,
            us_citizenship_status: null,
            veteran_status: null,
          }
      const name = type + '_' + parties.size
      parties.set(key, name)
      await emit(type, name, data, 'sales')
      if (canonical(owner) === canonical(value)) {
        await link(type + '_has_source_http_request', name, source('owner'))
        const mail = mailing()
        if (mail) {
          await emit('normalized_address', 'normalized_address_mail', mail)
          await link(type + '_has_mailing_address', name, 'normalized_address_mail')
        }
      }
    }
    await link('sales_history_has_' + type, sale, parties.get(key))
  }
  const sales = await table('sales', [
    'Sale Date',
    'Sale Price',
    'Grantee',
    'InstrNo',
    'BOOK',
    'PAGE',
    'instr_desc',
  ])
  // Exclude non-transfer documents and placeholder history without a deed or amount.
  const instruments = new Map()
  for (const r of sales) {
    if (!r.InstrNo || /^0+$/.test(r.InstrNo)) continue
    if (instruments.has(r.InstrNo) && instruments.get(r.InstrNo) !== JSON.stringify(r))
      throw Error('Conflicting transfer instrument')
    instruments.set(r.InstrNo, JSON.stringify(r))
  }
  const transfers = sales.filter(
    (r) =>
      r.instr_desc !== 'DEATH CERTIFICATE' &&
      !(
        r.instr_desc === 'UNKNOWN' &&
        !r['Sale Price'] &&
        !r.InstrNo &&
        !/[1-9]/.test(r.BOOK + r.PAGE)
      ),
  )
  transfers.sort((a, b) => b['Sale Date'].localeCompare(a['Sale Date']))
  for (const [index, row] of transfers.entries()) {
    const name = 'sales_history_' + index
    const record = { ownership_transfer_date: date(row['Sale Date']) }
    if (row['Sale Price']) record.purchase_price_amount = amount(row['Sale Price'])
    if (!record.ownership_transfer_date && record.purchase_price_amount === undefined)
      throw invalidSourceRecord;
    await emit('sales_history', name, record, 'sales')
    await link('property_has_sales_history', 'property', name)
    await grantee(row.Grantee, name)
    const deed = {}
    const type = {
      'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
      'WARRANTY DEED': 'Warranty Deed',
      'QUIT CLAIM DEED': 'Quitclaim Deed',
      'TAX DEED': 'Tax Deed',
      'CORRECTION DEED': 'Correction Deed',
      'TRUSTEE DEED': "Trustee's Deed",
    }[row.instr_desc]
    if (type) deed.deed_type = type
    if (row.InstrNo && !/^0+$/.test(row.InstrNo)) deed.instrument_number = row.InstrNo
    if (row.BOOK && !/^0+$/.test(row.BOOK)) deed.book = row.BOOK
    if (row.PAGE && !/^0+$/.test(row.PAGE)) deed.page = row.PAGE
    if (Object.keys(deed).length) {
      await emit('deed', 'deed_' + index, deed, 'sales')
      await link('sales_history_has_deed', name, 'deed_' + index)
    }
  }
  function emptyStructure() {
    return {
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
  }

  function emptyLayout() {
    return {
      flooring_material_type: null,
      size_square_feet: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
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
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
    }
  }

  function emptyLot() {
    return {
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
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
