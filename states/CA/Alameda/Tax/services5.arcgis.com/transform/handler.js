const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
function roll(year) {
  return (
    root +
    'Assessor_Office_Secured_Tax_Roll_' +
    year +
    '_to_' +
    (year + 1) +
    '/FeatureServer/' +
    (year === 2026 ? 6 : year === 2021 ? 1 : 0) +
    '/query'
  )
}
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  if (!number || !parts.join(' ') || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete Alameda situs')
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: text(row.SitusUnit) || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: /^\d{4}$/.test(text(row.SitusZip_4)) ? text(row.SitusZip_4) : null,
  }
}

function checkSite(row, number, line, unit, city, zip) {
  if (
    text(number) !== text(row.SitusStreetNumber) ||
    street(line) !== street(row.SitusStreetName) ||
    text(unit) !== text(row.SitusUnit) ||
    text(city) !== text(row.SitusCity) ||
    text(zip) !== text(row.SitusZip)
  )
    throw Error('Conflicting property address or unit')
}
function propertyFor(row) {
  const value = {
    parcel_identifier: row.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Assessor use labels SFR, 2plex/duplex and Condo-Res.
  if (['1100', '2200', '7300'].includes(row.UseCode)) {
    value.property_usage_type = 'Residential'
    if (row.UseCode === '2200') value.structure_form = 'Duplex'
    if (row.UseCode === '7300') value.property_type = 'Unit'
  }
  return value
}

function assessment(row, entries, year) {
  if (entries.length !== 1) throw Error('Ambiguous secured roll')
  const r = entries[0].attributes
  if (r.Sort_Parcel !== row.SortParcel) throw Error('Roll sort key mismatch')
  checkSite(
    row,
    r.Situs_Street_Number,
    r.Situs_Street_Name,
    r.Situs_Unit,
    r.Situs_City,
    r.Situs_Zip,
  )
  const { Land, Imps, HOEX, OTEX, Total_Net_Value } = r
  if (![Land, Imps, HOEX, OTEX, Total_Net_Value].every(Number.isFinite))
    throw Error('Incomplete secured roll')
  const value = {
    tax_year: year,
    property_building_amount: Imps,
    property_land_amount: Land,
    property_exemption_amount: HOEX + OTEX,
    property_taxable_value_amount: Total_Net_Value,
    monthly_tax_amount: null,
    period_start_date: year + '-07-01',
    period_end_date: year + 1 + '-06-30',
  }
  // Reconcile the gross amount before reporting it. Special assessments and
  // personal property can prevent a simple land + improvement reconciliation.
  if (Total_Net_Value + HOEX + OTEX === Land + Imps)
    value.property_assessed_value_amount = Land + Imps
  return value
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const id = /^APN='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    request('parcel').multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id && input.parcel_id !== id)
  )
    throw Error('Parcel input mismatch')
  async function features(name, url, key) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    if (
      r.url !== url ||
      r.multiValueQueryString.where[0] !== key + "='" + id + "'" ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some((x) => text(x.attributes[key]) !== id)
    )
      throw Error('Invalid ' + name + ' response or parcel mismatch')
    await source(name)
    return d.features
  }
  const data = await features('parcel', parcels, 'APN')
  if (data.length !== 1) throw Error('Ambiguous Alameda parcel')
  const feature = data[0],
    row = feature.attributes
  if (row.PrintParcel !== id || row.APN_SORT !== row.SortParcel || row.APN !== id)
    throw Error('Print parcel mismatch')
  const site = address(row)
  if (
    !site.unit_identifier &&
    text(row.SitusAddress) !==
      text([row.SitusStreetNumber, row.SitusStreetName, row.SitusCity, row.SitusZip].join(' '))
  )
    throw Error('Conflicting county situs')
  await emit('normalized_address', site, 'parcel')

  const property = propertyFor(row)
  await emit('property', property, 'parcel')

  const center = feature.centroid
  if (!(center?.x > -123 && center.x < -121 && center.y > 37 && center.y < 39))
    throw Error('Expected Alameda geographic centroid')
  await emit(
    'location',
    {
      latitude: center.y,
      longitude: center.x,
      block: null,
      section: null,
      township: null,
      range: null,
    },
    'parcel',
  )
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')

  let mapped = 0
  for (let year = 2019; year <= 2026; year++) {
    const origin = 'roll' + year
    const entries = await features(origin, roll(year), 'Print_Parcel')
    if (!entries.length) continue
    const value = assessment(row, entries, year)
    const name = 'tax_' + year,
      file = 'file_' + year
    await emit(name, value, origin, 'tax')
    await emit(
      file,
      {
        name: 'Alameda County secured roll ' + year + '-' + (year + 1) + ' APN ' + id,
        original_url:
          roll(year) +
          '?where=Print_Parcel%3D%27' +
          id +
          '%27&outFields=%2A&returnGeometry=false&f=json',
      },
      origin,
      'file',
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', name, file)
    await link('property_has_tax', 'property', name)
    mapped++
  }
  if (!mapped) throw Error('No annual assessments')
}
