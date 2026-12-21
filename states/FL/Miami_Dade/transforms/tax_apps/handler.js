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

    await link('tax_has_file', key, 'file')
    if (t.CountyExemptionValue > 0) {
      const single = exemptions.length === 1 && exemptions[0].Value === t.CountyExemptionValue
      const ex = 'tax_exemption_' + year
      await emit(
        'tax_exemption',
        {
          tax_year: year,
          exemption_type: single ? types[exemptions[0].Description] || null : null,
          exemption_value: t.CountyExemptionValue,
          taxable_value_amount: county,
        },
        ex,
      )
      // This group permits one exemption link. All years retain source links.
      if (
        year ===
        Math.max(
          ...[...years].filter(([, entry]) => entry.taxable?.CountyExemptionValue > 0).map(([yr]) => yr),
        )
      )
        await link('tax_has_exemptions', key, ex)
    }
  }
  await emit('tax_authority', {
    authority_name: 'Miami-Dade County',
    authority_account_identifier: null,
    authority_category: 'County',
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_has_authority', 'tax_' + Math.max(...years.keys()), 'tax_authority')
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
