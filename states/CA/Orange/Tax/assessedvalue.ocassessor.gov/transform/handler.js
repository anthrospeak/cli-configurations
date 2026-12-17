export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.ASSESSMENT_NO
  if (
    !/^\d{3}-\d{3}-\d{2}$/.test(id) ||
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    request('parcel').multiValueQueryString.where[0] !== "ASSESSMENT_NO='" + id + "'"
  )
    throw Error('Ambiguous or mismatched APN')
  const apn = id.replace(/-/g, '')
  for (const raw of [
    input.parcel?.parcel_identifier,
    input.property?.parcel_identifier,
    input.parcel_id,
  ]) {
    if (raw != null && raw !== id && raw !== apn) throw Error('Seed APN mismatch')
  }
  const { x, y } = feature.centroid
  const points = JSON.parse(await readCapture('situs'))
  const matches = points.features.filter(
    ({ attributes: a }) =>
      [a.Address?.trim(), a.City?.trim()].join(' ') === row.SITE_ADDRESS.trim(),
  )
  const site = matches[0]?.attributes
  if (
    points.exceededTransferLimit ||
    matches.length !== 1 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    request('situs').multiValueQueryString.geometry[0] !== x + ',' + y ||
    site.StateAbbr !== 'CA' ||
    !/^\d{5}$/.test(site.ZipCode) ||
    site.Unit?.trim() ||
    site.Address.trim() !== site.AddressNumber + ' ' + site.StreetName.trim()
  )
    throw Error('Missing, multi-unit or conflicting address point')
  const parts = site.StreetName.trim().split(/\s+/)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!parts.length || parts.some((s) => direction.test(s))) throw Error('Ambiguous street')
  const address = {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: site.City.trim(),
    street_number: String(site.AddressNumber),
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    postal_code: site.ZipCode,
    plus_four_postal_code: null,
    unit_identifier: null,
    route_number: null,
  }
  for (const seed of [input.address, input.normalized_address]) {
    if (!seed) continue
    for (const [k, v] of Object.entries(address))
      if (seed[k] != null && String(seed[k]).trim().toUpperCase() !== String(v ?? '').toUpperCase())
        throw Error('Seed address mismatch: ' + k)
  }
  const gis = await source('parcel')
  const point = await source('situs')
  await writeJson('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', gis)
  await link('normalized_address_has_source_http_request', 'normalized_address', point)

  const year =
    /^(18|19|20)\d\d$/.test(row.YEAR_BUILT) && Number(row.YEAR_BUILT) <= new Date().getUTCFullYear()
      ? Number(row.YEAR_BUILT)
      : null
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    ...(year && { build_status: 'Improved', property_structure_built_year: year }),
  })
  await link('property_has_source_http_request', 'property', gis)

  await writeJson('location', {
    longitude: x,
    latitude: y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', gis)
  await link('property_has_address', 'property', 'normalized_address')

  const roll = JSON.parse(await readCapture('assessment'))
  const v = roll.data
  if (
    roll.error ||
    v?.apn !== apn ||
    request('assessment').multiValueQueryString.apn[0] !== apn ||
    !/^\d{4}$/.test(roll.year) ||
    ![v.land_value, v.improvement, v.gross_value, v.exemption_amount, v.net_value].every(
      Number.isFinite,
    ) ||
    v.gross_value - v.exemption_amount !== v.net_value
  )
    throw Error('Incorrect or incomplete assessment')
  const rollSource = await source('assessment')
  // Secured roll values, not tax bills. The roll distinguishes other
  // improvements and personal property from the building assessment.
  await writeJson('tax', {
    tax_year: Number(roll.year),
    property_land_amount: v.land_value,
    property_building_amount: v.improvement,
    property_assessed_value_amount: v.gross_value,
    property_exemption_amount: v.exemption_amount,
    property_taxable_value_amount: v.net_value,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_source_http_request', 'tax', rollSource)

  await writeJson('file', {
    name: 'Orange County secured assessment roll ' + roll.year,
    original_url: request('assessment').url + '?apn=' + apn,
  })
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  await link('file_has_source_http_request', 'file', rollSource)
  if (v.exemption_amount > 0) {
    await writeJson('tax_exemption', {
      tax_year: Number(roll.year),
      exemption_value: v.exemption_amount,
    })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
    await link('tax_exemption_has_source_http_request', 'tax_exemption', rollSource)
  }
  await writeJson('tax_authority', {
    authority_name: 'County of Orange',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_authority_has_source_http_request', 'tax_authority', rollSource)
}
