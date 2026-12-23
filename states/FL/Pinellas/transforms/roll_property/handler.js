const catalog = 'https://www.pcpao.gov/dal/databasefile/downloadDatabaseFile'
const tables = { property: 'RP_PROPERTY_INFO', rates: 'RP_MILLAGE_RATES', permits: 'RP_PERMITS' }
const directions = /^(?:N|S|E|W|NE|NW|SE|SW)?$/
const suffixes = 'Ave Dr St Blvd Rd Way Ln Ct Cir Ter Pl Trl Pkwy Loop Is Pt Plz Psge Trce Run Cswy Path Grn Hwy Xing Sq Rdg Row Cv Shl Bnd Pass Lndg Vis Gln Crk Vw Cor Cres Vlg Isle Blf'.split(' ')

function situs(p) {
  const street = [p.STR_NUM,p.STR_NUM_SFX,p.STR_PFX,p.STR_NAME,p.STR_SFX,p.STR_SFX_DIR,p.STR_UNIT].filter(Boolean).join(' ')
  const suffix = suffixes.find(s => s.toUpperCase() === p.STR_SFX)
  const unit = p.STR_UNIT?.replace(/^#\s*/, '')
  if (p.SITE_ADDRESS !== street || p.SITE_CITYZIP !== p.STR_CITY + ', FL ' + p.STR_ZIP ||
      !/^[A-Z][A-Z '-]*$/.test(p.STR_CITY) || !/^(?!00000)\d{5}$/.test(p.STR_ZIP) ||
      !/^[1-9]\d*$/.test(p.STR_NUM) || !/^(?:[A-Z]|1\/2)?$/.test(p.STR_NUM_SFX) ||
      !directions.test(p.STR_PFX) || !directions.test(p.STR_SFX_DIR) || (p.STR_SFX && !suffix) ||
      !/^[A-Z0-9 .'-]+$/.test(p.STR_NAME) || /\b(?:N|S|E|W|NW|NE|SW|SE|UNKNOWN|UNASSIGNED|TBD)\b/.test(p.STR_NAME) ||
      (p.STR_UNIT && !/^[A-Z0-9][A-Z0-9 .-]*$/.test(unit))) return null
  return {
    city_name: p.STR_CITY, county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: p.STR_ZIP, plus_four_postal_code: null,
    street_number: [p.STR_NUM, p.STR_NUM_SFX].filter(Boolean).join(' '),
    street_name: p.STR_NAME, street_suffix_type: suffix || null,
    street_pre_directional_text: p.STR_PFX || null, street_post_directional_text: p.STR_SFX_DIR || null,
    unit_identifier: unit || null, route_number: null
  }
}

const permitTypes = {
  POOL: 'PoolSpaInstallation', 'SPA/JAC/HT': 'PoolSpaInstallation', DOCK: 'DockAndShore',
  'SEA WALL': 'DockAndShore', FENCE: 'Fencing', 'WINDOWS/DOORS': 'ExteriorOpeningsAndFinishes',
  DEMOLITION: 'Demolition', 'BUILDING MOVE': 'StructureMove', FIRESPRINK: 'FireProtectionSystem',
  PLUMBING: 'Plumbing', ELECTRICAL: 'Electrical', 'SOLAR PANELS': 'Solar',
  'HEAT/AIR': 'MechanicalHVAC', ROOF: 'Roofing'
}
function date(value) {
  const iso = value.match(/^((?:19|20)\d{2}-\d{2}-\d{2}) 00:00:00$/)?.[1]
  return iso && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso ? iso : null
}
function amount(value) {
  return /^\d+(?:\.\d+)?$/.test(value) && Number(value) < Number.MAX_SAFE_INTEGER ? Number(value) : null
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const data = {}
  for (const c of input.captures.captures) {
    const table = tables[c.name]
    if (!table || data[c.name] || c.request?.url !== catalog || c.request.method !== 'POST' ||
        c.request.body !== 'hdn_tbl_name=' + table + '&hdn_ftype=csv' || c.request.multiValueQueryString ||
        c.provenance?.member !== table + '.csv' || c.provenance.source_id !== 'catalog')
      return reject('INVALID_CATALOG_CAPTURE')
    data[c.name] = JSON.parse(await readCapture(c.name))
  }
  const { property: p, permits = [], rates = [] } = data
  const key = p?.STRAP
  if (typeof key !== 'string' || !/^(?!0+$)\d{6}[A-Z0-9]{12}$/.test(key) ||
      key !== input.captures.request_identifier || key !== input.parcel?.parcel_identifier ||
      p.PARCEL_NUMBER !== key.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6') ||
      p.VISIBLE_YN !== 'Y' || p.STATUS !== '' || !['Residential','Condo','Commercial','Both'].includes(p.PARCEL_TYPE))
    return reject('INVALID_PARCEL_IDENTITY')
  const address = situs(p)
  if (!address) return reject('INVALID_PROPERTY_SITUS')
  const parcel_identifier = key.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$1 $2 $3 $4 $5 $6')
  const unit = p.PARCEL_TYPE === 'Condo' && /\bCONDO(?:MINIUM)?\b/i.test(p.PROPERTY_USE)
  const built = amount(p.TOTAL_GROSS_SQFT) > 0
  const property = {
    parcel_identifier, property_type: unit ? 'Unit' : built ? 'Building' : 'LandParcel',
    property_legal_description_text: p.LEGAL || null
  }
  if (unit) property.ownership_estate_type = 'Condominium'
  if (['Commercial','Residential'].includes(p.PARCEL_TYPE)) property.property_usage_type = p.PARCEL_TYPE
  if (built) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(p.TOTAL_LIVING_UNITS)) property.number_of_units = Number(p.TOTAL_LIVING_UNITS)
  if (/^(18|19|20)\d{2}$/.test(p.YEAR_BUILT)) property.property_structure_built_year = Number(p.YEAR_BUILT)
  if (p.SUBDIVISION && !/^NONE$/i.test(p.SUBDIVISION)) property.subdivision = p.SUBDIVISION

  if (!/^(?:19|20)\d{2}$/.test(p.ROLL_YEAR) || amount(p.CNTY_ASD_VALUE) === null)
    return reject('INVALID_ASSESSMENT')
  const tax = {
    tax_year: Number(p.ROLL_YEAR), property_assessed_value_amount: amount(p.CNTY_ASD_VALUE),
    property_market_value_amount: amount(p.CNTY_JST_VALUE), property_land_amount: amount(p.JUST_LAND),
    property_building_amount: amount(p.JUST_BUILDING), county_taxable_value_amount: amount(p.CNTY_TAXABLE_VALUE),
    school_taxable_value_amount: amount(p.SCHL_TAXABLE_VALUE), city_taxable_value_amount: amount(p.MUNI_TAXABLE_VALUE),
    millage_rate: amount(p.MILLAGE_RATE), monthly_tax_amount: null, period_start_date: null, period_end_date: null
  }
  // Only name taxing authorities when the exact district, final roll year and total rate match.
  if (!Array.isArray(rates) || rates.some(r => !Array.isArray(r) || r.length !== 8 ||
      r[0] !== p.TAX_DISTRICT || !r[2] || !r[3] || r[5] !== p.ROLL_YEAR + ' Final' || amount(r[6]) === null) ||
      new Set(rates.map(r => r[2])).size !== rates.length ||
      (rates.length && (tax.millage_rate === null || Math.abs(rates.reduce((n,r) => n + Number(r[6]), 0) - tax.millage_rate) > 1e-8)))
    return reject('CONFLICTING_MILLAGE')
  if (!Array.isArray(permits) || permits.some(r => !Array.isArray(r) || r.length !== 11 || r[0] !== key ||
      r[1] !== p.PARCEL_NUMBER || !r[2] || typeof r[7] !== 'string' || typeof r[8] !== 'string'))
    return reject('CONFLICTING_PERMIT')
  async function link(type, from, to) {
    await writeRelationship({ type, name: from + '_to_' + to, from, to })
  }
  for (const c of input.captures.captures) {
    const name = 'source_http_request_' + c.name
    await writeJson(name, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  async function entity(type, name, value, source = 'property') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    if (type === 'tax_jurisdiction') await link('tax_has_tax_jurisdiction', 'tax', name)
    else if (type !== 'property')
      await link(type === 'normalized_address' ? 'property_has_address' : 'property_has_' + type, 'property', name)
  }
  await entity('property', 'property', property)
  await entity('normalized_address', 'normalized_address', address)
  await entity('parcel', 'parcel', { parcel_identifier })
  const [range,township,section] = parcel_identifier.split(' ')
  const location = { range: range + 'E', township: township + 'S', section, block: null }
  const lat = Number(p.LATITUDE), lon = Number(p.LONGITUDE)
  if (lat > 27 && lat < 29 && lon > -84 && lon < -82) {
    location.latitude = lat
    location.longitude = lon
  }
  await entity('location', 'location', location)
  const acres = amount(p.ACREAGE)
  if (acres > 0) await entity('lot', 'lot', {
    lot_size_acre: acres, lot_area_sqft: null, lot_length_feet: null, lot_width_feet: null,
    lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    landscaping_features: null, view: null, fencing_type: null, fence_height: null, fence_length: null,
    driveway_material: null, driveway_condition: null, lot_condition_issues: null
  })
  await entity('tax', 'tax', tax)
  for (const [i, r] of rates.entries())
    await entity('tax_jurisdiction', 'tax_jurisdiction_' + (i+1), { jurisdiction_name: r[3] }, 'rates')

  // The same permit can have several work descriptions. Keep separate supported observations
  // and never infer a fee, completion date or final inspection from the valuation or sign-off.
  const seen = new Set()
  for (const row of permits) {
    const issue = date(row[7])
    if (!issue) continue
    const improvement = {
      permit_number: row[2], permit_issue_date: issue, improvement_type: permitTypes[row[4]] || null,
      improvement_status: null, completion_date: null, contractor_type: null
    }
    const closed = date(row[8])
    if (closed && closed >= issue) improvement.permit_close_date = closed
    const signature = JSON.stringify(improvement)
    if (seen.has(signature)) continue
    seen.add(signature)
    await entity('property_improvement', 'property_improvement_' + seen.size, improvement, 'permits')
  }
}
