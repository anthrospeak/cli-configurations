const url =
  'https://services.arcgis.com/iCGWaR7ZHc5saRIl/arcgis/rest/services/Nightly_OpenData_Update/FeatureServer/1/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw invalidSourceRecord;

  return a
}

function transfers(a) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(a.SALEDATE)
  if (!match) return []
  const [, m, d, y] = match
  const date = y + '-' + m + '-' + d
  const ms = Date.parse(date)
  if (
    !Number.isFinite(ms) ||
    ms < Date.UTC(1901, 0, 1) ||
    ms > Date.now() ||
    new Date(ms).toISOString().slice(0, 10) !== date
  )
    return []
  const price = a.SALEPRICE
  const filter =
    Number.isSafeInteger(price) && price > 0
      ? "SALEDATE='" + a.SALEDATE + "' AND SALEPRICE=" + price
      : null
  return [{ date, price, filter }]
}

// A price repeated on other parcels may be consideration for the whole group.
// Fetch only the aggregate count on this same layer.
const countQuery = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function validCount(result) {
  if (
    result.error ||
    result.exceededTransferLimit ||
    !Number.isSafeInteger(result.count) ||
    result.count < 1
  )
    throw Error('Missing or inconsistent sale count')
  return result.count
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:UNKNOWN|N\/A|NONE|TBD|NULL|NOT AVAILABLE|_?UNSPECIFIED|VACANT|NO ADDRESS|UNASSIGNED|UNDESIGNATED|PRIVATE|UNK|ADDRESS UNKNOWN|0+)$/i
const direction = /^(?:N|S|W|E|NW|NE|SW|SE)$/
const suffixes =
  'ST RD LN DR PL ROW CIR CT AVE WAY TER HWY TRL LOOP PKWY BLVD SQ PT PLZ VW RUN PASS CV PATH ALY HTS XING RDG PARK GLN'.split(
    ' ',
  )
function address(raw, city, zip) {
  let line = clean(raw)
  const unit = /(?:\s+(?:UNIT|STE|APT|SUITE)\s+|\s*#\s*)([A-Z0-9-]+)$/.exec(line)
  if (unit) line = line.slice(0, unit.index).trim()
  if (
    /[#,;&/]|(?:^| )(?:UNIT|STE|APT|SUITE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NOT AVAILABLE|VACANT|TBD|UNK|NULL|NONE)(?: |$)/.test(
      line,
    ) ||
    missing.test(unit?.[1] ?? '')
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Invalid street number')
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes.includes(words.at(-1)) ? words.pop() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    direction.test(name) ||
    /\s\d+$/.test(name) ||
    /^P\.?O\.? BOX\b/.test(name) ||
    suffixes.includes(name)
  )
    throw Error('Missing or ambiguous street')
  if (city && (!/^[A-Z .'-]+$/.test(city) || missing.test(city))) throw Error('Invalid situs city')
  if (zip && !/^89\d{3}$/.test(zip)) throw Error('Invalid situs ZIP')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Washoe',
    state_code: 'NV',
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let seq = 0,
    expected = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function evidence(name, query) {
    const entries = captures.filter((c) => c.name === name)
    const req = entries[0]?.request,
      q = req?.multiValueQueryString
    if (
      entries.length !== 1 ||
      !input.capture_documents[name] ||
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected Washoe request')
    expected++
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, entity, key = type, refs = ['parcel']) {
    await writeJson(key, entity)
    for (const ref of refs)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
    return key
  }

  const a = parcel(JSON.parse(await readCapture('parcel')))
  const query = parcelQuery(String(a.APN))
  await evidence('parcel', query)
  const raw = clean(a.FullAddress)
  const number = clean(a.STREETNUM),
    dir = clean(a.STREETDIR),
    street = clean(a.STREET)
  const streets = [number, dir, street].filter(Boolean).join(' ')
  if (!number || !street || raw !== streets) throw invalidSourceRecord;
  const site = address(raw, clean(a.CITY), clean(a.SITUSZIP))
  const meaningful = (v) => (clean(v) && !missing.test(clean(v)) ? String(v).trim() : null)
  const property = {
    parcel_identifier: a.STRAP,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (a.LAND_USE === '200') {
    property.property_usage_type = 'Residential'
    property.property_type = 'SingleFamily'
  }
  const zoning = meaningful(a.Zoning)
  if (zoning) property.zoning = zoning
  const sub = meaningful(a.SUBNAME)
  if (sub) property.subdivision = sub
  const built = a.YEARBLT
  if (Number.isInteger(built) && built > 1700 && built <= new Date().getUTCFullYear()) {
    property.property_structure_built_year = built
    property.build_status = 'Improved'
  }
  if (Number.isSafeInteger(a.UNITS) && a.UNITS > 0) property.number_of_units = a.UNITS
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const loc = {
    township: meaningful(a.TOWNSHIP),
    range: meaningful(a.RANGE),
    section: meaningful(a.SECTION_),
    lot: null,
    block: null,
  }
  if (Object.values(loc).some(Boolean)) {
    await emit('location', loc)
    await link('property_has_location', 'property', 'location')
  }
  const original_url =
    url +
    '?' +
    Object.entries(query)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
  await emit('file', { name: 'Washoe County parcel ' + a.PIN, original_url })
  await link('property_has_file', 'property', 'file')

  if (/^https:\/\/gis\.washoecounty\.us\/wrms\/adocs\/[0-9_\/]+$/.test(a.MAPLINK)) {
    await emit(
      'file',
      { name: 'Washoe County assessor map ' + a.PIN, original_url: a.MAPLINK },
      'file_map',
    )
    await link('property_has_file', 'property', 'file_map')
  }

  await emit('parcel', { parcel_identifier: a.STRAP })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(a.ACREAGE) && a.ACREAGE > 0) {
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
    lot.lot_size_acre = a.ACREAGE
    lot.lot_area_sqft = Math.round(a.ACREAGE * 43560)
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const stories = /^(\d+(?:\.\d+)?) STORY(?: FINISHED)?$/.exec(clean(a.STORIES))
  if (stories && Number(stories[1]) > 0) {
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
    structure.number_of_stories = Number(stories[1])
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // Labeled owner columns are independent of any parties to the recorded sale.
  const family = clean(a.LASTNAME).replace(/ ET AL$/, '')
  const given = clean(a.FIRSTNAME)
  const title = (s) => s[0] + s.slice(1).toLowerCase()
  const owners = []
  if (
    /^[A-Z]+$/.test(family) &&
    /^[A-Z]+(?: [A-Z])?(?: & [A-Z]+(?: [A-Z])?)?$/.test(given) &&
    !missing.test(given) &&
    !missing.test(family) &&
    !/^(?:INC|CORP|LLC|TRUST|LTD|BANK|LP)$/.test(family)
  ) {
    for (const value of given.split(' & ')) {
      const [first, middle] = value.split(' ')
      owners.push([
        'person',
        {
          first_name: title(first),
          middle_name: middle || null,
          last_name: title(family),
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ])
    }
  } else if (!given && / (LLC|INC|CORP|LTD|LP)\.?$/.test(family) && !family.includes(' & ')) {
    owners.push(['company', { name: family, sunbiz_document_number: null }])
  }

  // Additional comma-delimited owner columns carry separate people. A single
  // parcel mailing address is not necessarily the address of every co-owner.
  const primary = owners.length
  let mailing
  if (
    primary &&
    !clean(a.MAILING2) &&
    clean(a.MAILSTATE) === 'NV' &&
    clean(a.MAILCITY) &&
    /^\d{5}$/.test(clean(a.MAILZIP))
  ) {
    try {
      mailing = address(a.MAILING1, clean(a.MAILCITY), clean(a.MAILZIP))
      delete mailing.county_name
    } catch {
      /* Non-street postal lines stay in source evidence. */
    }
  }
  if (mailing) await emit('normalized_address', mailing, 'normalized_address_mail')
  for (const [i, [kind, person]] of owners.entries()) {
    const key = await emit(kind, person, kind + '_' + i)
    await link(kind + '_has_property', key, 'property')
    if (mailing && i < primary) await link(kind + '_has_mailing_address', key, 'normalized_address_mail')
  }

  const amount = (x) => (Number.isFinite(x) && x >= 0 ? x : null)
  const year = (val) => {
    if (!/^(?:19|20)\d{2}$/.test(String(val)) || Number(val) > new Date().getUTCFullYear() + 1)
      throw invalidSourceRecord;
    return Number(val)
  }
  const base = (y) => ({
    tax_year: year(y),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  // Individually rounded assessed components may differ from the published total by one dollar.
  const tax = base(a.TAXYEAR)
  if (
    [a.LANDAPR, a.BUILDAPR, a.TOTALAPR, a.LANDASS, a.BUILDASS, a.TOTALASS].some(
      (x) => amount(x) == null,
    ) ||
    a.LANDAPR + a.BUILDAPR !== a.TOTALAPR ||
    Math.abs(a.LANDASS + a.BUILDASS - a.TOTALASS) > 1
  )
    throw invalidSourceRecord;
  Object.assign(tax, {
    property_building_amount: a.BUILDAPR,
    property_land_amount: a.LANDAPR,
    property_taxable_value_amount: a.TOTALAPR,
    property_assessed_value_amount: a.TOTALASS,
  })
  const rolls = [tax]
  for (const roll of rolls) {
    const key = await emit('tax', roll, 'tax_' + roll.tax_year)
    await link('property_has_tax', 'property', key)
  }

  const sales = transfers(a)

  for (const [i, s] of sales.entries()) {
    const sale = { ownership_transfer_date: s.date },
      refs = ['parcel']
    if (s.filter) {
      const name = 'count' + i
      await evidence(name, countQuery(s.filter))
      refs.push(name)
      if (validCount(JSON.parse(await readCapture(name))) === 1) sale.purchase_price_amount = s.price
    }
    const key = await emit('sales_history', sale, 'sales_history_' + i, refs)
    // Sales History permits one primary property edge. Every row retains its evidence.
    if (!i) await link('property_has_sales_history', 'property', key)
  }

  if (captures.length !== expected) throw invalidSourceRecord;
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
