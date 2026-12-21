// Shelby County Register of Deeds, parcel detail. The O-prefixed fields and ZIP1/2
// belong to the owner. MUNI_JUR is a taxing jurisdiction, not a postal city.
const url = 'https://gis.register.shelby.tn.us/api/property/complete'
const valid = (id) =>
  typeof id === 'string' && /^(?!0+$)(?:\d{6}[A-Z]?|[A-Z]\d{4}[A-Z]{0,2})\d{5}[A-Z]?$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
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
    (type && suffix(name.split(' ').at(-1)) === suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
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
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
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
    county_name: 'Shelby',
  }
}

function select(response, id) {
  const { content: a, sales } = response.data ?? {}
  const pin = (v) => (typeof v === 'string' ? v.replaceAll(' ', '') : '')
  if (
    !valid(id) ||
    response.error ||
    response.data?.error ||
    pin(a?.PARID) !== id ||
    !Array.isArray(sales)
  )
    throw invalidSourceRecord;
  const line = clean(a.PROPERTY_LOCATION),
    name = clean(a.ADRSTR),
    suf = clean(a.ADRSUF)
  if (
    !Number.isSafeInteger(a.ADRNO) ||
    !name ||
    !suf ||
    !suffix(suf) ||
    clean(a.ADRSUF2) ||
    !Object.hasOwn(a, 'PUNITNO') ||
    (clean(a.PUNITDESC) && !clean(a.PUNITNO))
  )
    throw Error('Incomplete situs')
  const base = String(a.ADRNO) + ' ' + name
  const pre = line.match(/^\d+ (N|E|S|W|NE|SE|NW|SW) /)?.[1]
  if (
    (line !== base && (!pre || line !== a.ADRNO + ' ' + pre + ' ' + name)) ||
    (clean(a.ADRDIR) && clean(a.ADRDIR) !== pre)
  )
    throw Error('Conflicting property street')
  const site = siteOf({ street: line + ' ' + suf, unit: a.PUNITNO })
  if (/CONDO/.test(clean(a.LAND_USE)) && !site.unit_identifier) throw invalidSourceRecord;
  if (a.OFCARD !== 1) throw Error('Expected one property card')
  const seen = new Set()
  const rows = sales
    .map((s) => {
      const doc = s.TRANSNO?.trim(),
        m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.SALEDATE)
      const link = s.URL?.trim(),
        book = /^(\d+)-(\d+)$/.exec(doc)
      const reference =
        'https://search.register.shelby.tn.us/search/?' +
        (book ? 'book=' + book[1] + '&page=' + book[2] : 'instnum=' + doc)
      const noImage = link === 'https://www.register.shelby.tn.us/records-with-no-images'
      if (
        pin(s.PARID) !== id ||
        !m ||
        typeof doc !== 'string' ||
        !/^[A-Z0-9-]*$/.test(doc) ||
        (doc && seen.has(doc)) ||
        (!noImage && link !== reference)
      )
        throw invalidSourceRecord;
      seen.add(doc)
      const date = m[3] + '-' + m[1] + '-' + m[2]
      if (
        date < '1800-01-01' ||
        ['1899-12-30', '1900-01-01'].includes(date) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      // Omit nominal or unidentified transactions. New allocation or batch fields
      // must be reviewed before treating the publisher's parcel price as individual.
      if (s.PRICE != null && !/^\$(?:\d{1,3}(?:,\d{3})*|\d+)$/.test(s.PRICE))
        throw invalidSourceRecord;
      const price = Number(s.PRICE?.replace(/[$,]/g, ''))
      if (
        doc &&
        !noImage &&
        !a.MULTI_PARCEL &&
        !(a.PARCEL_COUNT > 1) &&
        !response.data.multiParcel &&
        price > 10 &&
        Number.isSafeInteger(price) &&
        !/MULTI|GROUP|BULK|PACKAGE/.test(clean(s.INSTRTYP)) &&
        !Object.keys(s).some(
          (k) => !['PARID', 'PRICE', 'TRANSNO', 'SALEDATE', 'INSTRTYP', 'URL'].includes(k),
        )
      )
        sale.purchase_price_amount = price
      return { doc, sale, book, link: doc ? link : null, noImage, code: clean(s.INSTRTYP) }
    })
    .sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
  return { a, site, rows }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures,
    r = c?.request,
    id = r?.json?.parcelid
  if (
    rest.length ||
    c?.name !== 'parcel' ||
    c.type !== 'json' ||
    c.path !== 'captures/parcel.json' ||
    r?.url !== url ||
    r.method !== 'POST' ||
    !valid(id) ||
    Object.keys(r).sort().join() !== 'headers,json,method,url' ||
    Object.keys(r.json).join() !== 'parcelid' ||
    Object.keys(r.headers).join() !== 'content-type' ||
    r.headers['content-type'] !== 'application/json' ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const { a, site, rows } = select(JSON.parse(await readCapture('parcel')), id)
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, value, suffix = '') {
    const key = type + suffix
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', r)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  // Only an explicit incorporated municipality belongs in this field.
  // The service supplies neither a postal city nor a property ZIP.
  const jurisdiction = clean(a.MUNI_JUR)
  if (
    [
      'ARLINGTON',
      'BARTLETT',
      'COLLIERVILLE',
      'GERMANTOWN',
      'LAKELAND',
      'MEMPHIS',
      'MILLINGTON',
    ].includes(jurisdiction)
  )
    site.municipality_name = jurisdiction
  const parcel_identifier = a.PARID.replaceAll(' ', '')
  const use = clean(a.LAND_USE).replace(/^- /, '')
  const property = {
    parcel_identifier,
    property_legal_description_text: null,
    property_type:
      use === 'SINGLE FAMILY'
        ? 'SingleFamily'
        : use === 'DUPLEX'
          ? 'Duplex'
          : site.unit_identifier
            ? 'Unit'
            : a.SFLA > 0
              ? 'Building'
              : 'LandParcel',
  }
  if (use === 'DUPLEX')
    Object.assign(property, {
      structure_form: 'Duplex',
      number_of_units: 2,
      number_of_units_type: 'Two',
    })
  if (clean(a.CURR_CLASS) === 'RESIDENTIAL') property.property_usage_type = 'Residential'
  if (Number.isInteger(a.YRBLT) && a.YRBLT >= 1700 && a.YRBLT <= 2026)
    property.property_structure_built_year = a.YRBLT
  if (Number.isSafeInteger(a.SFLA) && a.SFLA > 0) {
    property.livable_floor_area = String(a.SFLA)
    property.build_status = 'Improved'
  }
  if (clean(a.SUBDIV) && !invalid.test(clean(a.SUBDIV))) property.subdivision = a.SUBDIV.trim()
  await emit('property', property)
  const attach = async (type, data, relation = type) =>
    link('property_has_' + relation, 'property', await emit(type, data))
  await attach('normalized_address', site, 'address')
  if (clean(a.SUBLOT) && !invalid.test(clean(a.SUBLOT)))
    await attach('location', {
      lot: clean(a.SUBLOT),
      block: null,
      section: null,
      range: null,
      township: null,
    })
  await attach('file', {
    name: 'Shelby County Register parcel ' + parcel_identifier,
    original_url: url,
  })

  await attach('parcel', { parcel_identifier })
  const area = Number(a.CALC_SQFT)
  if (Number.isSafeInteger(area) && area > 0) {
    const lot = {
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
    lot.lot_area_sqft = area
    lot.lot_type = area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    if (Number.isFinite(a.ACRES) && a.ACRES > 0) lot.lot_size_acre = a.ACRES
    await attach('lot', lot)
  }
  const wall = {
    'BRICK VENEER': 'Brick',
    STUCCO: 'Stucco',
    VINYL: 'Vinyl Siding',
    'WOOD SIDING': 'Wood Siding',
  }[clean(a.EXTWALL_WD)]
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
  if (wall) structure.exterior_wall_material_primary = wall
  if (Number.isFinite(a.STORIES) && a.STORIES > 0) structure.number_of_stories = a.STORIES
  if (wall || structure.number_of_stories) await attach('structure', structure)
  if (clean(a.HEAT_WORD) === 'CENTRAL A/C AND HEAT') {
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
    utility.heating_system_type = 'Central'
    utility.cooling_system_type = 'CentralAir'
    await attach('utility', utility)
  }

  // A date-only sale may occur under multiple instrument references.
  // Keep each reference, even if its sale entity hashes to the same CID.
  const events = new Map()
  for (const [i, { sale, doc, book, link: href, noImage, code }] of rows.entries()) {
    const key = JSON.stringify(sale)
    let row = events.get(key)
    if (!row) {
      row = await emit('sales_history', sale, '_' + i)
      events.set(key, row)
      await link('property_has_sales_history', 'property', row)
    }
    if (!href) continue
    const file = await emit(
      'file',
      {
        name:
          'Shelby Register ' +
          sale.ownership_transfer_date +
          ' ' +
          code +
          ' ' +
          doc +
          (noImage ? ' (no image)' : ''),
        original_url: href,
      },
      '_' + i,
    )
    if (noImage) {
      await link('property_has_file', 'property', file)
      continue
    }
    const deed = book ? { book: book[1], page: book[2] } : { instrument_number: doc }
    if (code === 'WD') deed.deed_type = 'Warranty Deed'
    if (code === 'QC') deed.deed_type = 'Quitclaim Deed'
    if (code === 'SW') deed.deed_type = 'Special Warranty Deed'
    const ref = await emit('deed', deed, '_' + i)
    await link('sales_history_has_deed', row, ref)
    await link('deed_has_file', ref, file)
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
