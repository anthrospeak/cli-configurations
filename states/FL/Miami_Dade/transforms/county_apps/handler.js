const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const directions = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  STREET: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  RD: 'Rd',
  ROAD: 'Rd',
  BLVD: 'Blvd',
  DR: 'Dr',
  TER: 'Ter',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  WAY: 'Way',
  PL: 'Pl',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  HWY: 'Hwy',
  SQ: 'Sq',
  CSWY: 'Cswy',
  PATH: 'Path',
  LOOP: 'Loop',
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !name ||
    !/[A-Z1-9]/.test(name) ||
    /\b(?:UNKNOWN|UNK|NO SITE|NO SITUS|NO STREET|TO BE ASSIGNED|VACANT|UNASSIGNED|UNAVAILABLE|UNDETERMINED|TBD|NONE|NULL|ADDRESS|UNNAMED|UNDESIGNATED|N\/A|WITHHELD|EXEMPT|REDACTED|NOT ASSIGNED)\b|^0+$|[#,]/.test(
      name,
    ) ||
    name.split(' ').some((w) => directions.test(w)) ||
    (pre && !directions.test(pre)) ||
    (post && !directions.test(post)) ||
    (suffix && !Object.hasOwn(suffixes, suffix)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9./-]*$/.test(unit) || /^(?:0+|UNKNOWN|NONE|N\/A|TBD|NULL)$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffixes[suffix] ?? null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city || null,
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Miami Dade',
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] && zip[2] !== '0000' ? zip[2] : null,
  }
}

const endpoint = 'https://apps.miamidadepa.gov/PApublicServiceProxy/PaServicesProxy.ashx'
function folio(value) {
  if (
    typeof value !== 'string' ||
    !/^(?:\d{13}|\d{2}-\d{4}-\d{3}-\d{4})$/.test(value) ||
    /^0+$/.test(value.replace(/-/g, ''))
  )
    throw Error('Expected a Miami-Dade folio string')
  return value.replace(/-/g, '')
}
function check(card, requested) {
  const p = card.PropertyInfo
  if (card.Completed !== true || p?.Status !== 'AC Active' || folio(p.FolioNumber) !== requested)
    throw Error('Missing, inactive or conflicting Miami-Dade folio')
  if (!Array.isArray(card.SiteAddress) || card.SiteAddress.length !== 1)
    throw Error('Expected one unambiguous property address')
  const a = card.SiteAddress[0]
  const [num, extra, pre, name, suffix, post, unit, city, postal] = [
    a.StreetNumber,
    a.HouseNumberSuffix,
    a.StreetPrefix,
    a.StreetName,
    a.StreetSuffix,
    a.StreetSuffixDirection,
    a.Unit,
    a.City,
    a.Zip,
  ].map(clean)
  const street = [num, extra, pre, name, suffix, post, unit].filter(Boolean).join(' ')
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !zip ||
    zip[1] === '00000' ||
    !city ||
    /^(?:N\/A|UNKNOWN|NONE|NULL|TBD|REDACTED)$/.test(city) ||
    clean(a.Address) !== street + ', ' + city + ', FL ' + postal
  )
    throw invalidSourceRecord;
  if (
    clean(p.Subdivision) &&
    /^\d{9}$/.test(clean(p.Subdivision)) &&
    !requested.startsWith(clean(p.Subdivision))
  )
    throw Error('Conflicting folio and subdivision')
  const legalUnit = clean(card.LegalDescription?.Description).match(/(?:^|\|)UNIT ([\w.-]+)(?:\||$)/)
  if (legalUnit && legalUnit[1] !== unit) throw invalidSourceRecord;
  return address(
    num + extra,
    pre,
    name,
    suffix,
    post,
    unit,
    city === 'UNINCORPORATED COUNTY' ? null : city,
    zip,
  )
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = 'card'

  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== capture || captures[0].request.url !== endpoint)
    throw invalidSourceRecord;
  const request = captures[0].request,
    query = request.multiValueQueryString
  const source = 'source_http_request'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
  }
  await writeJson(source, request)
  await link('source_http_request_has_source_document', source, input.capture_documents[capture])

  if (query.folioNumber?.length !== 1 || query.Operation?.join() !== 'GetPropertySearchByFolio')
    throw Error('Unexpected appraiser request')
  const card = JSON.parse(await readCapture(capture))
  const site = check(card, folio(query.folioNumber[0]))
  const p = card.PropertyInfo,
    id = folio(p.FolioNumber)
  const legal = clean(card.LegalDescription?.Description).replace(/\|/g, '\n')
  const use = clean(p.DORDescription)
  const vacant = /^VACANT LAND/.test(use)
  const condo = /\bCONDOMINIUM\b/.test(use)
  const built = /^[12]\d{3}$/.test(p.YearBuilt) ? Number(p.YearBuilt) : undefined
  const kind = condo
    ? 'Condominium'
    : vacant
      ? 'VacantLand'
      : /SINGLE FAMILY/.test(use)
        ? 'SingleFamily'
        : /DUPLEX/.test(use)
          ? 'Duplex'
          : /TOWNHOUSE/.test(use)
            ? 'Townhouse'
            : built
              ? 'Building'
              : 'LandParcel'
  const usage = /EDUCATIONAL - PRIVATE/.test(use)
    ? 'PrivateSchool'
    : /REGIONAL SHOPPING CENTER/.test(use)
      ? 'ShoppingCenterRegional'
      : /HOTEL OR MOTEL/.test(use)
        ? 'Hotel'
        : /PROFESSIONAL SERVICE BLDG.*HEALTH CARE/.test(use)
          ? 'MedicalOffice'
          : /\bRESIDENTIAL\b/.test(use)
            ? 'Residential'
            : /\bCOMMERCIAL\b/.test(use)
              ? 'Commercial'
              : /\bINDUSTRIAL\b/.test(use)
                ? 'Industrial'
                : /WAREHOUSE/.test(use)
                  ? 'Warehouse'
                  : undefined
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: kind,
    property_usage_type: usage,
    property_structure_built_year: built,
    ownership_estate_type: condo ? 'Condominium' : undefined,
    number_of_units: p.UnitCount > 0 ? p.UnitCount : undefined,
    build_status: vacant ? 'VacantLand' : built ? 'Improved' : undefined,
    historic_designation: { Y: true, N: false }[p.HistoricPropertyFlag],
    subdivision: clean(p.SubdivisionDescription) || undefined,
    zoning: [p.PrimaryZone, p.PrimaryZoneDescription].filter(Boolean).join(' - ') || undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // Miami-Dade publishes the township and range without their tens digits.
  const section = id.slice(4, 6)
  await emit('location', {
    township: id[2] === '0' ? null : '5' + id[2],
    range: '56789'.includes(id[3]) ? '3' + id[3] : '012'.includes(id[3]) ? '4' + id[3] : null,
    section: +section >= 1 && +section <= 36 ? section : null,
    block: legal.match(/\b(?:BK|BLK|BLOCK) ([A-Z0-9]+)(?= |$)/m)?.[1] || null,
    lot: legal.match(/^LOT (\d+[A-Z]?)(?= BLK| BLOCK|$)/m)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Miami-Dade Property Appraiser folio record',
    original_url:
      endpoint + '?Operation=GetPropertySearchByFolio&clientAppName=PropertySearch&folioNumber=' + id,
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const current = (row) => row.RollYear === card.RollYear1
  const buildings = card.Building.BuildingInfos.filter(current)
  const count = new Set(buildings.map((b) => b.BuildingNo)).size
  if (count || p.FloorCount > 0) {
    await emit('structure', {
      ...{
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
      },
      number_of_buildings: count || undefined,
      number_of_stories: p.FloorCount > 0 ? p.FloorCount : undefined,
    })
    await link('property_has_structure', 'property', 'structure')
  }
  const extras = card.ExtraFeature.ExtraFeatureInfos.filter(current)
  if (extras.some((x) => /^Cent A\/C/i.test(x.Description))) {
    await emit('utility', {
      ...{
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
      },
      cooling_system_type: 'CentralAir',
    })
    await link('property_has_utility', 'property', 'utility')
  }
  if (p.LotSize > 0) {
    const size = p.LotSize
    const lot = {
      ...{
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
      },
      lot_area_sqft: Number.isInteger(size) ? size : null,
      lot_size_acre: size / 43560,
      lot_type: size > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    }
    const dimensions = legal.match(/\bLOT SIZE (\d+)(?:\.0+)? X (\d+)(?:\.0+)?(?:\n|$)/)
    if (dimensions && +dimensions[1] * +dimensions[2] === size) {
      lot.lot_length_feet = +dimensions[1]
      lot.lot_width_feet = +dimensions[2]
    }
    const paving = extras.filter((x) => /^Paving - /.test(x.Description))
    if (paving.length && paving.every((x) => x.Units > 0)) {
      lot.paving_area_sqft = paving.reduce((total, x) => total + x.Units, 0)
      const material = paving[0].Description.slice(9)
      if (
        paving.every((x) => x.Description === paving[0].Description) &&
        ['Asphalt', 'Concrete', 'Gravel', 'Pavers', 'Brick'].includes(material)
      )
        lot.paving_type = material
    }
    const fences = extras.filter((x) => /Fence/i.test(x.Description))
    if (fences.length && fences.every((x) => /^Chain-link Fence/.test(x.Description)))
      lot.fencing_type = 'ChainLink'
    if (fences.length && fences.every((x) => /^Aluminum .*Fence/.test(x.Description)))
      lot.fencing_type = 'Aluminum'
    const lights = extras.filter((x) => /^Light Standard/.test(x.Description))
    if (
      lights.length &&
      lights.every(
        (x) => /^Light Standard - 10-30 ft High - \d+ Fixtures?$/.test(x.Description) && x.Units > 0,
      )
    ) {
      lot.site_lighting_type = 'LightStandard10to30ft'
      lot.site_lighting_fixture_count = lights.reduce(
        (n, x) => n + x.Units * Number(x.Description.match(/(\d+) Fixture/)[1]),
        0,
      )
    }
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }

  const parties = new Map()
  async function party(raw, sale) {
    const name = clean(raw)
    if (!name || /^(C\/O|ET AL|UNKNOWN|N\/A)\b/.test(name)) return
    const company = /\b(?:LLC|INC|CORP|CORPORATION|INCORPORATED|LTD|LP|LLP|PRTSHP)\.?$/.test(name)
    const person = name.match(/^([A-Z]{2,}) ([A-Z]) ([A-Z]{2,})$/)
    if (
      !company &&
      (!person || /\b(?:TRUST|BANK|GROUP|ASSOC|DEPT|ESTATE|COMPANY|HOTEL|COMMUNITY)\b/.test(name))
    )
      return
    const type = company ? 'company' : 'person'
    const title = (word) => word[0] + word.slice(1).toLowerCase()
    if (!parties.has(name)) {
      const key = type + '_' + parties.size
      const data = company
        ? { name, sunbiz_document_number: null }
        : {
            ...{
              birth_date: null,
              first_name: null,
              last_name: null,
              middle_name: null,
              prefix_name: null,
              suffix_name: null,
              us_citizenship_status: null,
              veteran_status: null,
            },
            first_name: title(person[1]),
            middle_name: person[2],
            last_name: title(person[3]),
          }
      await emit(type, data, key)
      parties.set(name, key)
    }
    const key = parties.get(name)
    if (sale) await link('sales_history_has_' + type, sale, key)
    else await link(type + '_has_property', key, 'property')
  }
  for (const name of new Set(card.OwnerInfos.map((row) => clean(row.Name)))) await party(name)
  const jurisdictions = new Set()

  const value = (x) => (Number.isFinite(x) && x >= 0 ? x : undefined)
  const years = new Map()
  for (const [key, rows] of [
    ['assessment', card.Assessment.AssessmentInfos],
    ['taxable', card.Taxable.TaxableInfos],
  ]) {
    for (const row of rows) {
      if (!Number.isInteger(row.Year) || row.Year < 1900) throw invalidSourceRecord;
      if (!years.has(row.Year)) years.set(row.Year, {})
      const pair = years.get(row.Year)
      if (pair[key]) throw Error('Multiple ' + key + ' rows for one year')
      pair[key] = row
    }
  }
  if (!years.size) throw invalidSourceRecord;
  for (const [year, { assessment: a = {}, taxable: t = {} }] of years) {
    const buildings = card.Building.BuildingInfos.filter((b) => b.RollYear === year)
    if (new Set(buildings.map((b) => b.BuildingNo + '/' + b.SegNo)).size !== buildings.length)
      throw Error('Duplicate building segment for one tax year')
    const benefits = card.Benefit.BenefitInfos.filter((b) => b.TaxYear === year)
    const sum = (key) =>
      buildings.length && buildings.every((b) => value(b[key]) !== undefined)
        ? buildings.reduce((total, b) => total + b[key], 0)
        : undefined
    const totalOnly =
      a.TotalValue > 0 && a.LandValue === 0 && a.BuildingOnlyValue === 0 && a.ExtraFeatureValue === 0
    const county = value(t.CountyTaxableValue)
    const data = {
      tax_year: year,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: totalOnly ? null : (value(a.BuildingOnlyValue) ?? null),
      property_assessed_value_amount: value(a.AssessedValue),
      property_market_value_amount: value(a.TotalValue),
      property_land_amount: totalOnly ? undefined : value(a.LandValue),
      building_depreciated_value_amount: sum('DepreciatedValue'),
      building_replacement_cost_amount: sum('ReplacementCostNew'),
      city_taxable_value_amount: value(t.CityTaxableValue),
      county_taxable_value_amount: county,
      property_taxable_value_amount: county,
      school_taxable_value_amount: value(t.SchoolTaxableValue),
      special_district_taxable_value_amount: value(t.RegionalTaxableValue),
      property_exemption_amount: value(t.CountyExemptionValue),
      homestead_cap_loss_amount: value(
        benefits.find((b) => b.Description === 'Save Our Homes Cap')?.Value,
      ),
    }
    if (
      data.property_market_value_amount == null &&
      data.property_assessed_value_amount == null &&
      county == null &&
      data.school_taxable_value_amount == null &&
      data.property_building_amount == null
    )
      throw invalidSourceRecord;
    const key = 'tax_' + year
    await emit('tax', data, key)
    await link('property_has_tax', 'property', key)
    const exemptions = benefits.filter((b) => b.Type === 'Exemption' && value(b.Value) > 0)
    const types = { Homestead: 'Homestead', 'Second Homestead': 'Add. Homestead' }

    for (const [field, kind, name] of [
      ['County', 'County', 'Miami-Dade County'],
      ['School', 'School Board', null],
      ['City', 'Municipal', site.city_name],
      ['Regional', 'Special District', null],
    ]) {
      const taxable = value(t[field + 'TaxableValue']),
        amount = value(t[field + 'ExemptionValue'])
      if (taxable == null || (field === 'City' && !name && taxable === 0 && !amount)) continue
      const jurisdiction = 'tax_jurisdiction_' + field.toLowerCase()
      if (!jurisdictions.has(field)) {
        await emit(
          'tax_jurisdiction',
          { jurisdiction_type: kind, jurisdiction_name: name },
          jurisdiction,
        )
        jurisdictions.add(field)
      }
      await link('tax_has_tax_jurisdiction', key, jurisdiction)
      if (!amount) continue
      const applicable = exemptions.filter(
        (b) => field !== 'School' || b.Description !== 'Second Homestead',
      )
      const exact = applicable.reduce((v, b) => v + b.Value, 0) === amount
      const rows = exact ? applicable : [{ Value: amount }]
      for (const [i, row] of rows.entries()) {
        const ex = 'tax_exemption_' + year + '_' + field.toLowerCase() + '_' + i
        await emit(
          'tax_exemption',
          {
            tax_year: year,
            exemption_type: types[row.Description] || null,
            exemption_value: row.Value,
            taxable_value_amount: taxable,
          },
          ex,
        )
        await link('tax_jurisdiction_has_tax_exemption', jurisdiction, ex)
      }
    }
  }

  const references = new Set()
  const history = card.SalesInfos.map((row) => {
    const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(row.DateOfSale)
    if (!date) throw invalidSourceRecord;
    const iso = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    const book = clean(row.OfficialRecordBook),
      page = clean(row.OfficialRecordPage)
    const recorded = /^\d+$/.test(book) && +book > 0 && /^\d+$/.test(page) && +page > 0
    if (recorded && references.has(book + '/' + page)) throw Error('Repeated transfer instrument')
    if (recorded) references.add(book + '/' + page)
    const sale = { ownership_transfer_date: iso }
    // The price of a group of parcels or a nominal correction is not a subject purchase price.
    if (
      Number.isFinite(row.SalePrice) &&
      row.SalePrice > 0 &&
      !/more than one parcel|multiple parcels|min(?:imum)? consideration/i.test(
        row.QualificationDescription,
      )
    )
      sale.purchase_price_amount = row.SalePrice
    return { sale, row, book, page, recorded }
  }).sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
  for (const [i, { sale, row, book, page, recorded }] of history.entries()) {
    const key = 'sales_history_' + i
    await emit('sales_history', sale, key)

    await link('property_has_sales_history', 'property', key)
    const deed_type = { WDE: 'Warranty Deed', QCD: 'Quitclaim Deed' }[row.SaleInstrument]
    if (recorded || deed_type) {
      const deed = 'deed_' + i
      await emit(
        'deed',
        { book: recorded ? book : undefined, page: recorded ? page : undefined, deed_type },
        deed,
      )
      await link('sales_history_has_deed', key, deed)
    }
    for (const name of new Set([row.GranteeName1, row.GranteeName2].map(clean))) await party(name, key)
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
