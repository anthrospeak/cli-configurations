const layer =
  'https://utility.arcgis.com/usrsvcs/servers/9b9c9fd45bdc4c39a2bd518da39d1e1c/rest/services/InformationKiosk/MapServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{11}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["ParcelNumber='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
const missing =
  /^(?:N\/?A|NOT (?:APPLICABLE|AVAILABLE|ASSIGNED)|X+|0+|NO (?:ADDRESS|NAME|STREET|SITUS)(?: ASSIGNED)?|NONE|NULL|TBD|UNK|UNNAMED|PRIVATE|VACANT|COUNTY)$|\b(?:REDACTED|EXEMPT|CONFIDENTIAL|UNKNOWN|WITHHELD|UNASSIGNED)\b/
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.ParcelNumber !== id ||
    a.ParcelFormat !== id.replace(/^(..)(..)(..)(...)(....)(....)$/, '$1-$2-$3-$4-$5-$6') ||
    (a.ParcelWithURL && !a.ParcelWithURL.endsWith('?PID=' + id))
  )
    throw invalidSourceRecord;
  const [number, dir, name, suffix, unit] = [a.PadNum, a.PadDir, a.PadName, a.PadStreet, a.Address2].map(
    upper,
  )
  const street = [number, dir, name, suffix].filter(Boolean).join(' ')
  const prefix = street + (unit ? ' #' + unit : '') + ' '
  const full = upper(a.PropertyAddress)
  const locality = full.slice(prefix.length).match(/^([A-Z][A-Z .'-]*) FL (3[234]\d{3})$/)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^([NS]?[EW]?|[NS])$/.test(dir) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE)\b|#/.test(name) ||
    (suffix && (!/^[A-Z]{2,6}$/.test(suffix) || missing.test(suffix))) ||
    (unit && (!/^[A-Z0-9-]+$/.test(unit) || missing.test(unit))) ||
    street !== upper(a.Address) ||
    !full.startsWith(prefix) ||
    !locality ||
    missing.test(locality[1]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(locality[1]) ||
    locality[2] !== String(a.Zip)
  )
    throw invalidSourceRecord;
  const address = {
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: locality[1],
    state_code: 'FL',
    postal_code: locality[2],
    plus_four_postal_code: null,
    county_name: 'Seminole',
    country_code: 'US',
    route_number: null,
  }
  return { a, address }
}
const emptyLot = {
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
const emptyLayout = {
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
const emptyStructure = {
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.ParcelNumber
  const expected = query(id)
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== layer ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0])
  )
    throw invalidSourceRecord;
  const { a, address } = parcel(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await emit('normalized_address', address)
  const legal = upper(a.LegalDescription)
  const units = /\bMULTI FAMILY ([2-9]) UNITS\b/.exec(a.DORCode)?.[1]
  const built = a.YearBuilt || undefined
  if (a.BuildingCount === 1 && built && a.YearLastBldgBuilt && built !== a.YearLastBldgBuilt)
    throw Error('Conflicting single building year')
  if (
    built &&
    (!Number.isInteger(built) ||
      built < 1700 ||
      built > new Date().getUTCFullYear() + 1 ||
      (a.YearLastBldgBuilt && built > a.YearLastBldgBuilt))
  )
    throw invalidSourceRecord;
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: clean(a.LegalDescription) || null,
    property_type: /CONDO/.test(a.DORCode) && address.unit_identifier ? 'Unit' : 'LandParcel',
    property_usage_type: ['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(
      a.PrimaryPropertyType,
    )
      ? a.PrimaryPropertyType
      : undefined,
    property_structure_built_year: built,
    subdivision: clean(a.Subdivision) || undefined,
    zoning: clean(a.Zoning) || undefined,
    build_status: { Improved: 'Improved', Vacant: 'VacantLand' }[a.VacantImproved],
    number_of_units: units ? Number(units) : undefined,
    structure_form: /\bTOWNHOME\b/.test(a.DORCode) ? 'TownhouseRowhouse' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const coords = { latitude: a.Latitude, longitude: a.Longitude }
  if (
    (a.Latitude != null || a.Longitude != null) &&
    (!Number.isFinite(a.Latitude) ||
      !Number.isFinite(a.Longitude) ||
      a.Latitude < 28 ||
      a.Latitude > 29 ||
      a.Longitude < -82 ||
      a.Longitude > -80)
  )
    throw invalidSourceRecord;
  const [section, township, range] = a.ParcelFormat.split('-')
  await emit('location', {
    ...coords,
    section,
    township,
    range,
    lot: /^LOT ([\dA-Z-]+)\b(?! *(?:&|AND|,))/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Seminole County GIS Property Details ' + a.ParcelFormat,
    original_url: input.captures.sourceUrl.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  const geometry = { ...coords }
  // The geometry schema can express only one ring. Never flatten holes into its exterior.
  if (rings?.length === 1) {
    const points = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      String(points[0]) !== String(points[points.length - 1])
    )
      throw Error('Invalid parcel boundary')
    geometry.polygon = points.map(([longitude, latitude]) => ({ longitude, latitude }))
  }
  if (geometry.polygon || coords.latitude != null) {
    await emit('geometry', geometry)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (Number.isFinite(a.GISAcres) && a.GISAcres > 0) {
    await emit('lot', {
      ...emptyLot,
      lot_size_acre: a.GISAcres,
      lot_area_sqft: Math.round(a.GISAcres * 43560),
      lot_type: a.GISAcres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (a.BuildingCount > 0) {
    const single = a.BuildingCount === 1
    const stories =
      single && a.MinBaseFloors > 0 && a.MinBaseFloors === a.MaxBaseFloors ? a.MaxBaseFloors : undefined
    await emit('structure', {
      ...emptyStructure,
      number_of_buildings: a.BuildingCount,
      number_of_stories: stories,
    })
    await link('property_has_structure', 'property', 'structure')
    // The reported living area and bedrooms are habitable interior spaces. Gross area can include open porches.
    if (single && a.VacantImproved === 'Improved' && a.TotalLivingArea > 0) {
      if (a.TotalGrossArea > 0 && a.TotalGrossArea < a.TotalLivingArea)
        throw Error('Living area exceeds gross area')
      await emit('layout', {
        ...emptyLayout,
        space_type: 'Living Area',
        space_type_index: '1',
        is_exterior: false,
        is_finished: true,
        size_square_feet: a.TotalLivingArea,
        livable_area_sq_ft: a.TotalLivingArea,
        built_year: built,
      })
      await link('property_has_layout', 'property', 'layout')
      await link('layout_has_structure', 'layout', 'structure')
      if (
        a.TotalBedrooms != null &&
        (!Number.isInteger(a.TotalBedrooms) || a.TotalBedrooms < 0 || a.TotalBedrooms > 200)
      )
        throw Error('Invalid bedroom count')
      for (let i = 1; i <= a.TotalBedrooms; i++) {
        const key = 'layout_bedroom_' + i
        await emit(
          'layout',
          {
            ...emptyLayout,
            space_type: 'Bedroom',
            space_type_index: String(i),
            is_exterior: false,
            is_finished: true,
          },
          key,
        )
        await link('property_has_layout', 'property', key)
        await link('layout_has_layout', 'layout', key)
      }
    }
  }
  const owner = clean(a.OwnerName)
  const owners = []
  if (/\b(?:LLC|INC|CORP|LTD|LP)\.?$/i.test(owner) && !/[;&]/.test(owner))
    owners.push(['company', { name: owner, sunbiz_document_number: null }])
  else if (!/\b(?:TRUST|TRUSTEE|TR|ESTATE|ET AL|JR|SR|II|III|IV|LIFE EST|INC|LLC)\b/i.test(owner)) {
    // In the surname-first index the portion before the single comma applies to the given names.
    const m = /^([A-Z][a-z]+(?: [A-Z][a-z]+)*), ([A-Z][a-z]+(?: [A-Z])?(?: & [A-Z][a-z]+(?: [A-Z])?)?)$/.exec(
      owner,
    )
    if (m)
      for (const given of new Set(m[2].split(' & '))) {
        const [first_name, middle] = given.split(' ')
        owners.push([
          'person',
          {
            last_name: m[1],
            first_name,
            middle_name: middle || null,
            prefix_name: null,
            suffix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
        ])
      }
  }
  // Parse the owner's printed address independently. Zip4 and MailingCity on this layer
  // do not reliably describe the situs or the owner's mailing city.
  const mail = upper(a.OwnerAddress).match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|BLVD|CIR|CT|CV|DR|HWY|LN|LOOP|PKWY|PL|RD|RUN|ST|TER|TRL|WAY)(?: (?:#|APT |STE |UNIT )([A-Z0-9-]+))? ([A-Z][A-Z '-]*), FL (3[234]\d{3})(?:-(\d{4}))?$/,
  )
  const useMail =
    owners.length &&
    a.OwnerCountry === 'USA' &&
    mail &&
    ![mail[3], mail[5], mail[6]].some((v) => v && missing.test(v)) &&
    !/\b(?:N|S|W|E|NW|NE|SW|SE|UNIT|APT|STE|SUITE)\b/.test(mail[3] + ' ' + mail[6]) &&
    (!a.Zip4 || !mail[8] || a.Zip4 === mail[8])
  if (useMail) {
    const mailing = {
      street_number: mail[1],
      street_pre_directional_text: mail[2] || null,
      street_name: mail[3],
      street_suffix_type: mail[4][0] + mail[4].slice(1).toLowerCase(),
      street_post_directional_text: null,
      unit_identifier: mail[5] || null,
      city_name: mail[6],
      state_code: 'FL',
      country_code: 'US',
      postal_code: mail[7],
      plus_four_postal_code: mail[8] || null,
      route_number: null,
    }
    if (Object.keys(mailing).every((k) => k === 'plus_four_postal_code' || mailing[k] === address[k]))
      mailing.county_name = address.county_name
    await emit('normalized_address', mailing, 'normalized_address_mail')
  }
  for (const [i, [type, value]] of owners.entries()) {
    const key = type + '_' + i
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    if (useMail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
  const year = Number(a.TaxrollYr)
  const {
    AssessedValue: assessed,
    TaxableValue: taxable,
    TotalJustValue: market,
    AppraisedBuildingValue: building,
    AppraisedLandValue: land,
  } = a
  if (
    !/^\d{4}$/.test(a.TaxrollYr) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    ![assessed, taxable, market].every((v) => Number.isFinite(v) && v >= 0) ||
    taxable > assessed ||
    [building, land, a.AdjustedAgricultureValue, a.TotalBaseReplacementValue].some(
      (v) => v != null && (!Number.isFinite(v) || v < 0),
    )
  )
    throw invalidSourceRecord;
  await emit('tax', {
    tax_year: year,
    property_assessed_value_amount: assessed,
    property_taxable_value_amount: taxable,
    property_exemption_amount: assessed - taxable,
    property_market_value_amount: market,
    property_building_amount: building ?? null,
    property_land_amount: land ?? undefined,
    agricultural_valuation_amount: a.AdjustedAgricultureValue ?? undefined,
    building_replacement_cost_amount: a.TotalBaseReplacementValue ?? undefined,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  const names = clean(a.MillageDescription).split(/, */),
    codes = clean(a.MillCode).split(/, */)
  if (names.length !== codes.length || new Set(codes).size !== codes.length)
    throw Error('Conflicting millage entries')
  for (const [i, name] of names.entries()) {
    if (!name && !codes[i]) continue
    if (!name || !/^\d+$/.test(codes[i])) throw Error('Incomplete millage entry')
    const kind =
      {
        Schools: 'School District',
        Fire: 'Fire District',
        SJWM: 'Water District',
        'County General Fund': 'County',
        'Road District': 'Special District',
      }[name] || (/^City /.test(name) ? 'Municipal' : null)
    const key = 'tax_jurisdiction_' + i
    await emit('tax_jurisdiction', { jurisdiction_type: kind, jurisdiction_name: name }, key)
    await link('tax_has_tax_jurisdiction', 'tax', key)
  }

  if (a.LastSaleDate != null) {
    const date = a.LastSaleDate,
      price = a.LastSaleAmt
    if (
      !Number.isSafeInteger(date) ||
      date % 86400000 ||
      date < Date.UTC(1800, 0, 1) ||
      date > Date.now() ||
      new Date(date).getUTCFullYear() !== a.LastSaleYear ||
      (price != null && (!Number.isFinite(price) || price < 0))
    )
      throw invalidSourceRecord;
    await emit('sales_history', {
      ownership_transfer_date: new Date(date).toISOString().slice(0, 10),
      purchase_price_amount: price > 0 ? price : undefined,
    })
    await link('property_has_sales_history', 'property', 'sales_history')
  } else if (a.LastSaleYear || a.LastSaleAmt) throw Error('No complete dated sale')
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
