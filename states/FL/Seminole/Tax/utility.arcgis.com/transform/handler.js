const layer =
  'https://utility.arcgis.com/usrsvcs/servers/9b9c9fd45bdc4c39a2bd518da39d1e1c/rest/services/InformationKiosk/MapServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{11}$/.test(id))
    throw Error('Expected a compact Seminole parcel number')
  return { where: ["ParcelNumber='" + id + "'"], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
const missing =
  /^(?:N\/?A|NOT (?:APPLICABLE|AVAILABLE|ASSIGNED)|X+|0+|NO (?:ADDRESS|NAME|STREET|SITUS)(?: ASSIGNED)?|NONE|NULL|TBD|UNK|UNNAMED|PRIVATE|VACANT|COUNTY)$|\b(?:REDACTED|EXEMPT|CONFIDENTIAL|UNKNOWN|WITHHELD|UNASSIGNED)\b/
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (
    a.ParcelNumber !== id ||
    a.ParcelFormat !== id.replace(/^(..)(..)(..)(...)(....)(....)$/, '$1-$2-$3-$4-$5-$6') ||
    (a.ParcelWithURL && !a.ParcelWithURL.endsWith('?PID=' + id))
  )
    throw Error('Conflicting parcel identifiers')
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
    throw Error('Missing, ambiguous or conflicting property address')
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
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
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
    throw Error('Unmatched GIS capture')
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
    throw Error('Invalid building year')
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
    throw Error('Invalid parcel coordinates')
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
    throw Error('Incomplete or conflicting assessment')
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
    const key = 'tax_authority_' + i
    await emit(
      'tax_authority',
      { authority_name: name, authority_category: kind, authority_account_identifier: codes[i] },
      key,
    )
    // Both authority links are singular. Other levies retain their source links.
    if (kind === 'County') {
      await link('property_has_tax_authority', 'property', key)
      await link('tax_has_authority', 'tax', key)
    }
  }
  await link('tax_has_file', 'tax', 'file')
  if (a.HasHomestead === 'Yes') {
    await emit('tax_exemption', { tax_year: year, exemption_type: 'Homestead' })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
  }
}
