function clean(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
function address(line, mail = false) {
  if (!clean(line)) throw Error('No situs available')
  const m =
    /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?: ((?:APT|UNIT|STE|PMB|#) ?[A-Z0-9-]+))?, ([A-Z '-]+) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(line),
    )
  const suffixes =
    'Ave Blvd Bnd Br Cir Ct Cv Dr Fwy Grn Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
      ' ',
    )
  const suffix = suffixes.find((x) => x.toUpperCase() === m?.[4])
  if (!m || !suffix || /\b(?:APT|UNIT|STE|PMB|[NS][EW]?|[EW])\b/.test(m[3]) || (!mail && m[8] !== 'TX'))
    throw Error('Ambiguous address')
  return {
    country_code: 'US',
    ...(!mail && { county_name: 'Montgomery' }),
    state_code: m[8],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[9],
    plus_four_postal_code: m[10] || null,
    route_number: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
  for (const entry of captures) {
    const { name, request } = entry
    if (requests[name]) throw Error('Duplicate capture')
    requests[name] = request
    const ref = 'source_http_request_' + sequence
    await writeJson(ref, request)
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Use --embed-captures')
    await link('source_http_request_has_source_document', ref, doc)
    refs[name] = ref
  }
  const source = (type, key, cap) => link(type + '_has_source_http_request', key, refs[cap])
  async function emit(type, key, record, ...sources) {
    await writeJson(key, record)
    for (const cap of sources) await source(type, key, cap)
  }
  const layer = JSON.parse(await readCapture('gis'))
  const f = layer.features?.[0]?.attributes
  const id = String(f?.pid)
  if (
    layer.features?.length !== 1 ||
    layer.exceededTransferLimit ||
    !/^\d+$/.test(id) ||
    String(f.PIN) !== id ||
    requests.gis.multiValueQueryString.where[0] !== 'pid=' + id ||
    requests.gis.url !==
      'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'
  )
    throw Error('Invalid or mismatched GIS parcel')
  const situs = address(f.situs)
  const { results: roll, totalProperty } = JSON.parse(await readCapture('roll'))
  if (totalProperty?.propertyCount !== roll?.length) throw Error('Incomplete property roll')
  if (
    requests.roll.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    requests.roll.json.pid.value !== id ||
    !roll.length ||
    roll.some(
      (x) => String(x.pid) !== id || x.webSuppression || x.confidential || !/^\d{4}$/.test(x.pYear),
    )
  )
    throw Error('Inconsistent roll')
  const owners = roll.filter((x) => Number(x.pYear) === Number(f.pYear))
  if (!owners.length) throw Error('GIS year missing from MCAD')
  const current = owners[0]
  // A reused property ID must not import another parcel's history.
  // Earlier rolls may omit the subdivision index prefix that MCAD now displays.
  const platText = (v) => clean(v).replace(/^S\d+ - /, '')
  if (
    roll.some(
      (x) =>
        x.geoID !== current.geoID ||
        platText(x.legalDescription) !== platText(current.legalDescription) ||
        (x.fullSitus && clean(x.fullSitus) !== clean(current.fullSitus)),
    )
  )
    throw Error('Historical parcel or situs changed')
  for (const x of owners) {
    if (
      x.state !== 'TX' ||
      clean(x.city) !== situs.city_name ||
      String(x.zip) !== [situs.postal_code, situs.plus_four_postal_code].filter(Boolean).join('-') ||
      clean(x.streetPrefix) !== clean(situs.street_pre_directional_text) ||
      !x.primarySitus ||
      x.inactive ||
      clean(x.fullSitus).replace(/,/g, '') !== clean(f.situs).replace(/,/g, '') ||
      clean(x.legalDescription) !== clean(f.legalDescription) ||
      clean(x.lot) !== clean(f.Lot) ||
      clean(x.block) !== clean(f.Block) ||
      x.geoID !== current.geoID ||
      x.streetNum !== situs.street_number ||
      clean(x.streetName) !== situs.street_name ||
      clean(x.streetSuffix) !== clean(situs.street_suffix_type) ||
      clean(x.streetSecondary) !== clean(situs.unit_identifier) ||
      x.condoUnit ||
      x.mhSpaceNum
    )
      throw Error('MCAD and GIS parcel details disagree')
  }
  const residential = f.stateCd === 'A1'
  const built =
    Number.isInteger(f.imprvActualYearBuilt) &&
    f.imprvActualYearBuilt >= 1700 &&
    f.imprvActualYearBuilt <= Number(f.pYear)
  const property = {
    parcel_identifier: id,
    property_type: residential ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: f.legalDescription || null,
  }
  if (residential) property.property_usage_type = 'Residential'
  if (built) {
    property.property_structure_built_year = f.imprvActualYearBuilt
    property.build_status = 'Improved'
  }
  const subdivision = f.legalDescription?.match(/^(?:S\d+ - )?([^,]+),\s*(?:BLOCK|LOT)\b/i)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property, 'gis', 'roll')
  await emit('normalized_address', 'normalized_address', situs, 'gis', 'roll')
  const location = {
    lot: current.lot || null,
    block: current.block || null,
    range: null,
    township: null,
    section: null,
  }
  if (Number(current.latitude) > 0 && Number(current.longitude) < 0) {
    location.latitude = Number(current.latitude)
    location.longitude = Number(current.longitude)
  }
  await emit('location', 'location', location, 'roll')
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', 'file', { name: 'MCAD roll ' + id, original_url: requests.roll.url }, 'roll')
  await link('property_has_file', 'property', 'file')
  // The roll can repeat parcel values once per owner. Never add them together.
  const assessments = new Map()
  for (const x of roll) {
    if (!x.valueReady) continue
    const year = Number(x.pYear)
    const tax = {
      tax_year: year,
      property_land_amount: x.landValue,
      property_building_amount: x.improvementValue,
      property_assessed_value_amount: x.appraisedValue,
      property_market_value_amount: x.marketValue,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (![x.landValue, x.improvementValue, x.appraisedValue, x.marketValue].every(Number.isFinite))
      throw Error('Incomplete roll values')
    if (assessments.has(year) && JSON.stringify(assessments.get(year)) !== JSON.stringify(tax))
      throw Error('Conflicting owner valuations')
    assessments.set(year, tax)
  }
  if (!assessments.size) throw Error('No published assessments')
  for (const [year, tax] of assessments) {
    const key = 'tax_' + year
    await emit('tax', key, tax, 'roll')
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
}
