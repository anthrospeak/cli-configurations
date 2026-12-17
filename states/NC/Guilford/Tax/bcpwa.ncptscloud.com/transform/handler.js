const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const json = async (name) => JSON.parse(await readCapture(name))
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  const p = await json('parcel')
  const id = p.pin + '-' + p.pinExt
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin?.replace(/-/g, '') === p.pin)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    request('search').multiValueQueryString.query[0] !== id ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    p.parcelId !== p.reid ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    !p.physicalAddressStreetNumber ||
    !p.physicalAddressStreetName ||
    !p.physicalAddressCity ||
    !/^\d{5}$/.test(p.physicalAddressZip) ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw Error('Unverified Guilford parcel')
  const locality = [p.physicalAddressCity, p.physicalAddressState, p.physicalAddressZip].join(' ')
  if (clean(p.propertyAddress2).replace(/-\d{4}$/, '') !== clean(locality))
    throw Error('Conflicting locality')
  const street = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
    p.physicalAddressStreetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    clean(street) !== clean(p.locationAddress) ||
    (p.physicalAddressStreetMisc && !/^(?:UNIT |APT |#)[A-Z0-9-]+$/.test(p.physicalAddressStreetMisc))
  )
    throw Error('Conflicting or incomplete street or unit')
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Guilford',
    state_code: 'NC',
    country_code: 'US',
    postal_code: p.physicalAddressZip,
    plus_four_postal_code: p.physicalAddressPlus || null,
  }
  await entity('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', key('search'))
  return { p, id, address, entity, link, request, captures, json, key }
}

async function property({ p, id, entity, link }) {
  const b = p.buildings.length === 1 ? p.buildings[0] : null
  const data = {
    parcel_identifier: id,
    property_legal_description_text: p.propertyDescription || null,
    property_type: p.buildings.length || p.sectionBuildings.length ? 'Building' : 'LandParcel',
    zoning: p.zoning || null,
  }
  if (/^(RESIDENTIAL|TOWNHOUSE|MULTI-FAMILY)/.test(p.landClass)) data.property_usage_type = 'Residential'
  if (b) {
    if (b.units > 0 && !/DUPLEX|TRIPLEX/.test(b.description)) data.number_of_units = b.units
    if (/^[12]\d{3}$/.test(b.yearBuilt)) data.property_structure_built_year = Number(b.yearBuilt)
    if (Number(b.percentComplete) === 100) data.build_status = 'Improved'
    if (/TOWNHOME/.test(b.description)) data.structure_form = 'TownhouseRowhouse'
  }
  await entity('property', data)
  await link('property_has_address', 'property', 'normalized_address')
  // NC civil townships and plat sections are not PLSS coordinates.
  await entity('location', {
    township: null,
    range: null,
    section: null,
    block: /(?:^| )(?:BLK |BLOCK |B(?=\d))([A-Z0-9-]+)\b/.exec(p.propertyDescription)?.[1] ?? null,
    lot:
      /\b(?:LO:|LOT ) *([A-Z0-9-]+)/.exec(p.propertyDescription)?.[1] ??
      /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(p.propertyDescription)?.[1] ??
      null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Guilford NCPTS land record ' + id,
    original_url: 'https://lrcpwa.ncptscloud.com/api/getParcelDetails?ParcelId=' + p.id,
  })
  await link('property_has_file', 'property', 'file')
}

function checkSitus(p, b) {
  const s = b.situs
  const norm = (v) => clean(v).replace(/\bAV\b/g, 'AVE')
  const full = norm(p.propertyAddress1)
  const short = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
  ]
    .filter(Boolean)
    .join(' ')
  // Old abstracts predate structured addresses and occasionally omit the suffix.
  // Allow only missing parts, never a conflicting number, unit, suffix or ZIP.
  const locality = [s.postalCity, s.state, s.zip].filter(Boolean).join(' ')
  let line = norm(s.formattedAddress).replace(/-\d{4}$/, '')
  if (locality && line.endsWith(' ' + locality)) line = line.slice(0, -locality.length - 1)
  const partial =
    !s.streetType && !p.physicalAddressStreetMisc && !p.physicalAddressDirectionSuffix && line === short
  if (
    (line !== full && !partial) ||
    (s.parcelNum && s.parcelNum !== '-1' && s.parcelNum !== p.reid) ||
    (s.streetNum && s.streetNum !== p.physicalAddressStreetNumber) ||
    (s.streetName && s.streetName !== p.physicalAddressStreetName) ||
    (s.streetType && norm(s.streetType) !== norm(p.physicalAddressStreetType)) ||
    (s.zip && s.zip !== p.physicalAddressZip) ||
    (s.state && s.state !== 'NC') ||
    (s.postalCity && s.postalCity !== p.physicalAddressCity && !(s.postalCity === 'GUILFORD' && !s.zip))
  )
    throw Error('Tax situs differs from assessor for year ' + b.taxYear)
  return line === full && s.postalCity === p.physicalAddressCity && s.zip === p.physicalAddressZip
}

export async function handler(helpers) {
  const ctx = await context(helpers)
  await property(ctx)
  const { p, entity, link, captures, request, json, key } = ctx
  const base = 'https://bcpwa.ncptscloud.com/api/'
  const rows = []
  let total
  for (const { name } of captures.filter((c) => c.name.startsWith('bills-'))) {
    const page = await json(name)
    if (request(name).url !== base + 'AdvancedBillSearch' || request(name).json.parcelId !== p.reid)
      throw Error('Misdirected bill history')
    total = page.totalCount
    rows.push(...page.results.map((row) => ({ row, name })))
  }
  if (rows.length !== total) throw Error('Incomplete bill history')
  const history = rows.filter(
    ({ row }) => row.parcelId === p.reid && row.billParentType === 'Real Property',
  )
  if (!history.length || history.length !== captures.filter((c) => c.name.startsWith('bill-')).length)
    throw Error('Missing detail')
  let verified = false
  const years = new Set()
  for (const { row, name } of history) {
    const source = 'bill-' + row.id
    const b = await json(source)
    if (
      request(source).url !== base + 'GetbillDetails' ||
      request(source).multiValueQueryString.BillId[0] !== row.id ||
      b.id !== row.id ||
      b.parcelId !== p.reid ||
      b.formattedBillNumber !== row.billNumber ||
      b.taxYear !== row.taxYear ||
      b.parentSubtype !== 'Real Property' ||
      b.billType !== 'REG' ||
      b.monthsBilled !== 12 ||
      years.has(b.taxYear)
    )
      throw Error('Conflicting, supplemental or partial-year bill')
    years.add(b.taxYear)
    if (checkSitus(p, b)) verified = true
    const lines = b.billLineItems.filter((l) => l.levyType === 'TAX')
    if (!lines.length || !lines.every((l) => Number.isFinite(l.levyAmount)))
      throw Error('Missing levies')
    const assessed = b.adjustedRealValue ?? b.realValue
    const exempt = b.adjustedExemptValue ?? b.exemptValue
    const taxable = (b.adjustedUseValue ?? b.useValue) - exempt
    const data = {
      tax_year: Number(b.taxYear),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
      yearly_tax_amount: Math.round(lines.reduce((sum, v) => sum + v.levyAmount, 0) * 100) / 100,
      property_assessed_value_amount: assessed,
      property_exemption_amount: exempt,
    }
    // NCPTS quotes per $100. Verify the taxable base against each rounded levy before conversion.
    if (
      taxable > 0 &&
      lines.every(
        (l) =>
          Number.isFinite(l.taxRate) && Math.abs(l.levyAmount - (taxable * l.taxRate) / 100) < 0.011,
      )
    ) {
      data.millage_rate = Number((10 * lines.reduce((sum, v) => sum + v.taxRate, 0)).toFixed(6))
      data.property_taxable_value_amount = taxable
      if (lines.some((l) => l.taxDistrict === 'GUILFORD')) data.county_taxable_value_amount = taxable
      if (p.specialDistrict && lines.some((l) => p.specialDistrict.split(',').includes(l.taxDistrict)))
        data.special_district_taxable_value_amount = taxable
      if (p.city && lines.some((l) => l.taxDistrict === clean(p.city)))
        data.city_taxable_value_amount = taxable
    }
    const current = b.taxYear === p.taxYear && assessed === p.totalPropertyValue
    if (current) {
      data.property_land_amount = p.totalLandValueAssessed
      data.property_building_amount = p.totalBuildingValueAssessed
      if (p.buildings.length === 1 && !p.sectionBuildings.length) {
        data.building_depreciated_value_amount = p.buildings[0].totalDepreciatedValue ?? undefined
        data.building_replacement_cost_amount = p.buildings[0].totalAdjustedReplacementValue ?? undefined
      }
    }
    const tax = await entity('tax', data, 'tax_' + b.taxYear, source)
    await link('property_has_tax', 'property', tax)
    await link('tax_has_source_http_request', tax, key(name))
    if (current) await link('tax_has_source_http_request', tax, key('parcel'))
    const file = await entity(
      'file',
      {
        name: 'Guilford tax bill ' + b.formattedBillNumber,
        original_url: base + 'GetbillDetails?BillId=' + b.id,
      },
      'file_' + b.taxYear,
      source,
    )
    await link('tax_has_file', tax, file)
  }
  if (!verified) throw Error('No full bill situs matches the property')
  await entity(
    'tax_authority',
    {
      authority_name: 'Guilford County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'tax_authority',
    'bills-0',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
}
