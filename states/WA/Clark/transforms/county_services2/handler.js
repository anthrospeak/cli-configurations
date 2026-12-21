const upper = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const dirs = /^(N|E|S|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  RD: 'Rd',
  WAY: 'Way',
  CT: 'Ct',
  DR: 'Dr',
  PL: 'Pl',
  LN: 'Ln',
  LOOP: 'Loop',
  TER: 'Ter',
  PKWY: 'Pkwy',
  CIR: 'Cir',
  HWY: 'Hwy',
  TRL: 'Trl',
  PLZ: 'Plz',
  PATH: 'Path',
  SQ: 'Sq',
  ALY: 'Aly',
}
function address(line, city, zip, sub = '') {
  const raw = upper(line)
  const parts = /^([1-9]\d{0,5}[A-Z]?) (.+?) (\w+)(?: (?:UNIT |APT |STE |# ?)([A-Z\d-]+))?$/.exec(raw)
  if (!parts || !Object.hasOwn(suffixes, parts[3]))
    throw Error('Unrecognized Clark site street or number')
  const words = parts[2].split(' ')
  const dir = dirs.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const unit = upper(sub).replace(/^(?:UNIT |APT |STE |# ?)/, '')
  if (
    (parts[4] && unit && parts[4] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    [parts[4], unit].some((v) => v && /^(?:N\/A|NONE|UNKNOWN|NULL|TBD|0+)$/.test(v))
  )
    throw invalidSourceRecord;
  const town = upper(city),
    postal = upper(zip)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    words.some((w) => dirs.test(w)) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|UNASSIGNED|UNNAMED|UNIT|APT|STE|VACANT|MULTIPLE|NO ADDRESS|UNAVAILABLE)\b/.test(
      name + ' ' + town,
    ) ||
    (town && !/^[A-Z][A-Z '-]*$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_pre_directional_text: dir,
    street_name: name,
    street_suffix_type: suffixes[parts[3]],
    street_post_directional_text: null,
    unit_identifier: parts[4] || unit || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Clark',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(-4) && postal.length > 5 ? postal.slice(-4) : null,
  }
}
// Clark County GIS, Taxlots for Public Use. Prop_id identifies the account, not a search by land stack.
const url =
  'https://services2.arcgis.com/ylxwjFBdCPBzP16d/arcgis/rest/services/TaxlotsforPublicUse/FeatureServer/0/query'
function query(id) {
  return {
    where: ['Prop_id = ' + id],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (String(a.Prop_id) !== id || a.AcctTypeDesc !== 'Real' || a.LandProp_id !== a.Prop_id)
    throw invalidSourceRecord;
  const unit = upper(a.SitusBldgNum) + upper(a.SitusUnit)
  const line = [
    a.SitusHsNum,
    a.SitusHsSub,
    a.SitusStDir,
    a.SitusStName,
    a.SitusStType,
    unit ? 'UNIT ' + unit : '',
  ]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const city = upper(a.SitusCity),
    zip = upper(a.SitusZip1)
  if (
    line !== upper(a.SitusAddrs) ||
    upper(a.SitusAddrsFull) !== [line, city, zip].join(', ') ||
    upper(a.SitusCityStateZip) !== [city, 'WA', zip].join(' ') ||
    a.SitusHsSub?.trim()
  )
    throw Error('Conflicting Clark situs components')
  const site = address(line, city, zip, unit)
  if (
    site.street_name !== upper(a.SitusStName) ||
    site.street_pre_directional_text !== (upper(a.SitusStDir) || null)
  )
    throw invalidSourceRecord;
  return site
}
function record(data, id) {
  if (
    !/^[1-9]\d{0,8}$/.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const site = parcel(a, id)
  return { a, site }
}
function evidence(input, id) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'account' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([name, [value]]) =>
        name + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (input.captures.sourceUrl !== url + (url.endsWith('/property') ? '/' : '') + '?' + encoded)
    throw invalidSourceRecord;
  return req
}
function writers({ input, writeJson, writeRelationship }, req) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function base(property, site, label) {
    await writeJson('source_http_request', req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.account,
    )
    await emit('property', property)
    await emit('normalized_address', site)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('file', {
      name: label + ' ' + property.parcel_identifier,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
    await link('property_has_file', 'property', 'file')
  }
  return { base, link, emit }
}
async function location(data, emit, link, legal = '') {
  const { x, y } = data.features[0].centroid || {}
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -124 ||
    x >= -121 ||
    y <= 45 ||
    y >= 46.5
  )
    throw Error('Missing or invalid Clark centroid')
  const lotBlock = /\bLOT (\w+) (?:BLK|BLOCK) (\w+)$/.exec(upper(legal))
  await emit('location', {
    longitude: x,
    latitude: y,
    section: null,
    township: null,
    range: null,
    block: lotBlock?.[2] || null,
    lot: lotBlock?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
}
async function boundary(data, emit, link) {
  const rings = data.features[0].geometry?.rings
  // Only a simple polygon can be represented without dropping holes or islands.
  if (!rings || rings.length !== 1) return
  const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
  if (
    data.spatialReference?.wkid !== 4326 ||
    polygon.length < 4 ||
    JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
    polygon.some(
      (p) => !(p.latitude > 45 && p.latitude < 46.5 && p.longitude > -124 && p.longitude < -121),
    )
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}
async function assessment(emit, link, year, land, building, market, taxable, amount) {
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    [land, building, market, taxable].some((x) => !Number.isFinite(x) || x < 0) ||
    Math.abs(land + building - market) > 0.01
  )
    throw invalidSourceRecord;
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_market_value_amount: market,
    property_taxable_value_amount: taxable,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (amount != null) {
    if (!Number.isFinite(amount) || amount < 0) throw invalidSourceRecord;
    tax.yearly_tax_amount = amount
  }
  const key = await emit('tax', tax, 'tax_' + year)
  await link('property_has_tax', 'property', key)
}
async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = String(data.features?.[0]?.attributes?.Prop_id)
  const { a, site } = record(data, id)
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.LegalShort?.trim() || null,
  }
  if (a.PlatType?.trim() === 'Plat' && a.PlatName?.trim()) property.subdivision = a.PlatName.trim()
  if (a.ZoneDesc?.trim() && !/^(?:NONE|UNKNOWN|N\/A|00)$/.test(upper(a.ZoneDesc)))
    property.zoning = a.ZoneDesc.trim()
  if (a.BldgPercentComp === 100 && a.BldgCount > 0) property.build_status = 'Improved'
  if (a.BldgCount === 1) {
    if (
      Number.isInteger(a.BldgYrBlt) &&
      a.BldgYrBlt >= 1700 &&
      a.BldgYrBlt <= new Date().getUTCFullYear()
    )
      property.property_structure_built_year = a.BldgYrBlt
    if (
      Number.isInteger(a.BldgEffYrBlt) &&
      a.BldgEffYrBlt >= 1700 &&
      a.BldgEffYrBlt <= new Date().getUTCFullYear()
    )
      property.property_effective_built_year = a.BldgEffYrBlt
    if (Number.isInteger(a.BldgSqft) && a.BldgSqft >= 10) property.total_area = String(a.BldgSqft)
  }
  if (Number.isSafeInteger(a.Units) && a.Units > 0) property.number_of_units = a.Units
  const usage = { 'STORAGE WAREHOUSE': 'Warehouse', 'CONVENIENCE STORE': 'RetailStore' }
  const cls = upper(a.PropertyUseClass)
  if (Object.hasOwn(usage, upper(a.BldgType))) property.property_usage_type = usage[upper(a.BldgType)]
  else if (/^(PLATTED |UNPLATTED )?RESIDENTIAL$/.test(cls)) property.property_usage_type = 'Residential'
  else if (['Commercial', 'Industrial', 'Agricultural'].includes(a.PropertyUseClass))
    property.property_usage_type = a.PropertyUseClass
  await base(property, site, 'Clark County GIS Taxlots for Public Use')
  await location(data, emit, link, a.LegalShort)
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await boundary(data, emit, link)
  if (a.AssrSqFt > 0 || a.AssrAc > 0) {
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
    if (Number.isInteger(a.AssrSqFt) && a.AssrSqFt > 0) lot.lot_area_sqft = a.AssrSqFt
    if (a.AssrAc > 0) lot.lot_size_acre = a.AssrAc
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isSafeInteger(a.BldgCount) && a.BldgCount > 0) {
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
      number_of_buildings: a.BldgCount,
    }
    if (a.BldgCount === 1) {
      if (upper(a.BldgStyle) === 'RANCH') structure.architectural_style_type = 'Ranch'
      const stories = /^([1-9]) STORY$/.exec(upper(a.BldgStyle))
      if (stories) structure.number_of_stories = Number(stories[1])
    }
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  if (a.AvYear + 1 !== a.TaxYear) throw Error('Conflicting tax and assessment years')
  await assessment(
    emit,
    link,
    a.TaxYear,
    a.MktLandVal,
    a.MktBldgVal,
    a.MktTotVal,
    a.TaxTotVal,
    a.TaxAmount,
  )
  if (a.SaleDate != null) {
    const ms = a.SaleDate
    if (!Number.isSafeInteger(ms) || ms > Date.now() || ms <= Date.UTC(1900, 0, 1))
      throw invalidSourceRecord;
    // The layer declares UTC. Accept only date stamps at UTC or Pacific midnight.
    if (![0, 7, 8].includes((((ms % 86400000) + 86400000) % 86400000) / 3600000))
      throw Error('Ambiguous sale time')
    const transfer = new Date(ms).toISOString().slice(0, 10)
    // SaleAmount is an excise transaction total. This record does not establish parcel allocation.
    await emit('sales_history', { ownership_transfer_date: transfer })
    await link('property_has_sales_history', 'property', 'sales_history')
  } else if (a.SaleExcise || a.SaleAmount) throw Error('No dated sale')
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
