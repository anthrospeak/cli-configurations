const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    /^99999/.test(part[1]) ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint = 'https://gis.wilson-co.com/arcgis/rest/services/Templets/ARCGIS_Templet/MapServer/41/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !parcelPattern.test(id) ||
    p.PIN !== id ||
    p.GISPIN !== id ||
    p.ParcelNumber !== id.replace(/-/g, '') ||
    p.OwnerID !== id.replace(/[-.]/g, '') ||
    clean(p.ParcelNumber2)
  )
    throw invalidSourceRecord;
  // CityCode and CityCodeDesc are district data. The ZIP belongs to the taxpayer.
  const site = street(p.PhysicalStreetAddress, null, null, p.PhysLcUnitNumber)
  if (
    clean(p.PhysLcStreetNumber) + clean(p.PhysLcStrNumberSuffix) !== site.street_number ||
    clean(p.PhysLcStreetName) !== site.street_name
  )
    throw invalidSourceRecord;
  for (const [v, k] of [
    [p.PhysLcStrDirection, 'street_pre_directional_text'],
    [p.PhysLcDirSuffix, 'street_post_directional_text'],
    [p.PhysLcStrType, 'street_suffix_type'],
  ])
    if (clean(v) && clean(v) !== clean(site[k])) throw invalidSourceRecord;
  return { p, site }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

function lot(acres, area) {
  return {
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
    lot_size_acre: acres > 0 ? acres : null,
    lot_area_sqft: area > 0 ? Math.round(area) : null,
    lot_type:
      acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
  }
}

async function boundary(data, put, link) {
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length) throw invalidSourceRecord;
  // A single polygon array cannot represent multiple components or holes.
  if (rings.length !== 1) return
  const points = rings[0]
  if (
    points.length < 4 ||
    points.some(
      ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < -85 || x > -75 || y < 33 || y > 37,
    ) ||
    points[0][0] !== points.at(-1)[0] ||
    points[0][1] !== points.at(-1)[1]
  )
    throw Error('Invalid parcel ring')
  await put('geometry', { polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}

function utility(fields) {
  return {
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
    ...fields,
  }
}

async function mapPreparedRecord(helpers) {
  const { caps, link, put, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
  const expected = {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    f: ['json'],
    returnGeometry: ['true'],
    outSR: ['4326'],
  }
  if (
    !id ||
    caps[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, site } = parcel(data, id)
  const property = {
    parcel_identifier: p.PIN,
    property_type: p.YearActuallyBuilt1Imp > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text:
      [p.LegalDescription1, p.LegalDescription2, p.LegalDescription3].map(clean).filter(Boolean).join(' ') ||
      null,
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.Description3)]
  if (usage) property.property_usage_type = usage
  if (p.YearActuallyBuilt1Imp > 0) {
    property.build_status = 'Improved'
    if (clean(p.MultipleImprovements) === '0') {
      if (['RESIDENTIAL SINGLE FAMILY', 'MANUFACTURED HOME'].includes(clean(p.Description1))) {
        if (clean(p.Description1) === 'MANUFACTURED HOME') {
          property.property_type = 'ManufacturedHome'
          if (clean(p.Description2) === 'MH-DOUBLE WIDE')
            property.structure_form = 'ManufacturedHousingMultiWide'
        } else {
          property.property_type = 'SingleFamily'
          property.number_of_units = 1
        }
        if (p.FinishedArea1Imp > 0) property.livable_floor_area = String(p.FinishedArea1Imp)
        if (
          /W\/ AC$/.test(clean(p.HVACDesc1Imp)) &&
          p.HVACNumberOFUnits1Imp === p.FinishedArea1Imp &&
          p.FinishedArea1Imp > 0
        )
          property.area_under_air = String(p.FinishedArea1Imp)
      }
      if (p.YearActuallyBuilt1Imp >= 1600 && p.YearActuallyBuilt1Imp < 2100)
        property.property_structure_built_year = p.YearActuallyBuilt1Imp
      if (p.EffYrBuilt >= 1600 && p.EffYrBuilt < 2100) property.property_effective_built_year = p.EffYrBuilt
    }
  }
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    township: clean(p.TownshipCodeDesc) || null,
    lot: null,
    block: null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Wilson County GIS tax parcel ' + id,
    original_url: helpers.input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await put('parcel', { parcel_identifier: p.PIN })
  await link('property_has_parcel', 'property', 'parcel')
  await boundary(data, put, link)
  if (p.MapAcres > 0) {
    await put('lot', lot(p.MapAcres, p['Shape.STArea()']))
    await link('property_has_lot', 'property', 'lot')
  }
  const hvac = clean(p.HVACDesc1Imp)
  const systems = {}
  if (hvac === 'FORCED HOT AIR W/ AC') systems.heating_system_type = 'Central'
  if (hvac.startsWith('FURNACE, ELECTRIC')) systems.heating_system_type = 'ElectricFurnace'
  if (hvac === 'HEAT PUMP ELECTRIC')
    Object.assign(systems, { heating_system_type: 'HeatPump', heating_fuel_type: 'Electric' })
  if (hvac === 'GAS PACK')
    Object.assign(systems, {
      heating_system_type: 'Gas',
      hvac_system_configuration: 'PackagedUnit',
      hvac_equipment_component: 'PackageUnit',
    })
  if (clean(p.MultipleImprovements) === '0' && Object.keys(systems).length) {
    await put('utility', utility(systems))
    await link('property_has_utility', 'property', 'utility')
  }
  if (
    !clean(p.Name2) &&
    !clean(p.Name3) &&
    /^[A-Z0-9 .'-]+ (LLC|INC|CORP|COMPANY|LTD|LP)\.?$/.test(clean(p.Name1))
  ) {
    await put('company', { name: clean(p.Name1), sunbiz_document_number: null })
    await link('company_has_property', 'company', 'property')
  }
  if (
    !Number.isInteger(p.TaxYear) ||
    p.TaxYear < 1900 ||
    p.TaxYear >= 2100 ||
    ![
      p.TotalFMVCurrent,
      p.LandFMVCur,
      p.ImproveFMVCur,
      p.TotalASVCurrent,
      p.LandASVCur,
      p.ImproveASVCur,
      p.TaxableValue,
    ].every((v) => Number.isFinite(v) && v >= 0) ||
    p.TotalFMVCurrent !== p.LandFMVCur + p.ImproveFMVCur ||
    p.TotalASVCurrent !== p.LandASVCur + p.ImproveASVCur
  )
    throw Error('Conflicting GIS valuation')
  await put('tax', {
    tax_year: p.TaxYear,
    property_market_value_amount: p.TotalFMVCurrent,
    property_land_amount: p.LandFMVCur,
    property_building_amount: p.ImproveFMVCur,
    property_assessed_value_amount: p.TotalASVCurrent,
    property_taxable_value_amount: p.TaxableValue,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  const raw = String(p.DateSold)
  const day = raw.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
  const kind = clean(p.SalesInstrumentDesc)
  if (
    /^\d{8}$/.test(raw) &&
    day > '1900-01-01' &&
    day !== '1970-01-01' &&
    day < '2100-01-01' &&
    /DEED|CERTIFICATE OF DEATH/.test(kind)
  ) {
    if (!Number.isSafeInteger(p.SaleDate) || new Date(p.SaleDate).toISOString().slice(0, 10) !== day)
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: day }
    const flags = [kind, p.QualifyCodeDesc, p.LegalDescription2, p.LegalDescription3].map(clean).join(' ')
    if (
      p.SalesAmount > 0 &&
      !clean(p.GroupingParcelNumber) &&
      !clean(p.QualifyCode) &&
      /DEED/.test(kind) &&
      !/\b(?:LOTS|PARCELS|TRACTS|BULK|MULTIPLE|PACKAGE|COMBINED|PARTIAL)\b|MULTI[- ]?PARCEL/.test(flags)
    )
      sale.purchase_price_amount = p.SalesAmount
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (/^\d+$/.test(p.DeedBook) && /^\d+$/.test(p.DeedPage)) {
      const deed = { book: p.DeedBook, page: p.DeedPage }
      if (kind === 'WARRANTY DEED') deed.deed_type = 'Warranty Deed'
      if (kind === 'QUITCLAIM DEED') deed.deed_type = 'Quitclaim Deed'
      await put('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  finish()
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
