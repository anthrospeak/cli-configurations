function address(row) {
  const fields = [
    'Situs_st_name', 'Situs_Community', 'Situs_unit_nbr', 'Situs_zip',
    'Situs_prfx_dir', 'Situs_sffx_dir', 'Situs_st_type', 'Situs_fraction',
  ]
  if (fields.some((key) => row[key] != null && typeof row[key] !== 'string'))
    return { reason: 'INVALID_SITUS_ADDRESS' }
  const clean = (v) => v?.trim() || ''
  const street = clean(row.Situs_st_name),
    city = clean(row.Situs_Community),
    unit = clean(row.Situs_unit_nbr)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.Situs_zip))
  const pre = clean(row.Situs_prfx_dir) || null
  const post = clean(row.Situs_sffx_dir) || null
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  if ((pre && !direction.test(pre)) || (post && !direction.test(post)))
    return { reason: 'INVALID_SITUS_DIRECTION' }
  const suffix = clean(row.Situs_st_type)
  const placeholder =
    /^(?:UNKNOWN|NONE|NULL|N\/?A|VACANT|NO (?:SITUS|ADDRESS)|UNASSIGNED|UNNAMED|TBD|0+)$/i
  if (
    !Number.isInteger(row.Situs_st_nbr) ||
    row.Situs_st_nbr <= 0 ||
    !street ||
    !/[A-Z]/i.test(street) ||
    placeholder.test(street) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !zip ||
    !/^9[12]/.test(zip[1]) ||
    clean(row.Situs_fraction) ||
    (unit && placeholder.test(unit))
  )
    return { reason: 'INVALID_SITUS_ADDRESS' }
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.Situs_st_nbr),
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}

// Match the County transform's single-site restrictions before comparing
// the two sources. A building, fractional address or range is ambiguous.
function parcelAddress(row) {
  if (
    [row.situs_building, row.nucleus_situs_thru_fractn].some(
      (v) => v != null && (typeof v !== 'string' || v.trim()),
    ) ||
    (row.nucleus_situs_from_nbr && row.nucleus_situs_from_nbr !== row.situs_address) ||
    (row.nucleus_situs_thru_nbr && row.nucleus_situs_thru_nbr !== row.situs_address)
  )
    return { reason: 'AMBIGUOUS_PARCEL_ADDRESS' }
  return address({
    Situs_st_nbr: row.situs_address,
    Situs_st_name: row.situs_street,
    Situs_Community: row.situs_community,
    Situs_unit_nbr: row.situs_suite,
    Situs_zip: row.situs_zip,
    Situs_prfx_dir: row.situs_pre_dir,
    Situs_sffx_dir: row.situs_post_dir,
    Situs_st_type: row.situs_suffix,
    Situs_fraction: row.situs_fraction,
  })
}

function requestFor(input, name, source) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (
    hits.length !== 1 || hits[0].request?.method !== 'GET' || !input.capture_documents[name] ||
    hits[0].provenance?.source_id !== source || hits[0].provenance.original_name !== name ||
    hits[0].provenance.kind !== 'capture'
  )
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  if (input.captures.captures.length !== 2) throw Error('Expected assessment and parcel evidence')
  const roll = requestFor(input, 'assessment', 'arcc')
  const query = requestFor(input, 'parcel', 'sandag')
  const body = await readCapture('assessment')
  const parcelBody = await readCapture('parcel')
  let rows, data
  try {
    rows = JSON.parse(body)
    data = JSON.parse(parcelBody)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_CAPTURE_JSON')
    throw error
  }
  const assessment = rows?.[0]
  const id = input.parcel?.parcel_identifier
  const numbers = roll.multiValueQueryString?.parcelNumber
  const where = query.multiValueQueryString?.where
  const row = data?.features?.[0]?.attributes
  if (
    typeof id !== 'string' || !/^(?!0{10})\d{10}$/.test(id) ||
    input.captures.request_identifier !== id || input.captures.assembly?.record_key !== id ||
    query.url !== 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    !Array.isArray(where) || where.length !== 1 || where[0] !== "apn='" + id + "'" ||
    data?.error || data?.exceededTransferLimit ||
    !Array.isArray(data?.features) || data.features.length !== 1 ||
    row?.apn !== id || row.apn_8 !== id.slice(0, 8)
  )
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    assessment?.Parcel_number !== id ||
    typeof assessment.Situs_state !== 'string' ||
    assessment.Situs_state.trim() !== 'CA' ||
    roll.url !== 'https://www.sdarcc.gov/bin/cosd/parcel-request' ||
    !Array.isArray(numbers) || numbers.length !== 1 || numbers[0] !== id ||
    !/^(19|20)\d{2}$/.test(assessment.Assessment_year) ||
    Number(assessment.Assessment_year) > new Date().getUTCFullYear() + 1 ||
    !Number.isFinite(assessment.Total_assessed_value) ||
    [
      'Land_Value',
      'Improvements_Value',
      'Total_assessed_value',
      'Total_exemptions_value',
      'Net_taxable_value',
    ].some((k) => assessment[k] != null && (!Number.isFinite(assessment[k]) || assessment[k] < 0))
  )
    return reject('INVALID_ASSESSMENT')
  const siteAddress = address(assessment)
  if (siteAddress.reason) return reject(siteAddress.reason)
  const parcelSite = parcelAddress(row)
  if (parcelSite.reason) return reject(parcelSite.reason)
  if (Object.keys(siteAddress).some((key) =>
    key !== 'plus_four_postal_code' && siteAddress[key] !== parcelSite[key]))
    return reject('CONFLICTING_SITUS_ADDRESS')
  if (siteAddress.plus_four_postal_code && parcelSite.plus_four_postal_code &&
      siteAddress.plus_four_postal_code !== parcelSite.plus_four_postal_code)
    return reject('CONFLICTING_ZIP_EXTENSION')
  siteAddress.plus_four_postal_code ??= parcelSite.plus_four_postal_code

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const rollSource = 'source_http_request_assessment'
  await writeJson(rollSource, roll)
  await link('source_http_request_has_source_document', rollSource, input.capture_documents.assessment)
  const parcelSource = 'source_http_request_parcel'
  await writeJson(parcelSource, query)
  await link('source_http_request_has_source_document', parcelSource, input.capture_documents.parcel)
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  await link('normalized_address_has_source_http_request', 'normalized_address', rollSource)
  await writeJson('property', {
    parcel_identifier: assessment.Parcel_number,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  // Tax requires this relationship. ARCC supplies no cadastral fields or coordinates.
  await writeJson('location', { township: null, range: null, section: null, block: null })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('property_has_source_http_request', 'property', rollSource)

  // The secured assessment roll does not state the tax due.
  await writeJson('file', {
    name: assessment.Assessment_year + ' San Diego secured assessment roll entry',
    original_url: roll.url + '?parcelNumber=' + assessment.Parcel_number,
  })
  await writeJson('tax', {
    tax_year: Number(assessment.Assessment_year),
    property_land_amount: assessment.Land_Value ?? null,
    property_building_amount: assessment.Improvements_Value ?? null,
    property_assessed_value_amount: assessment.Total_assessed_value,
    property_exemption_amount: assessment.Total_exemptions_value ?? null,
    ...(Number.isFinite(assessment.Net_taxable_value) && {
      property_taxable_value_amount: assessment.Net_taxable_value,
    }),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  // The secured roll gives a combined exemption total only. Its
  // Proposition 13 text describes an assessment cap, not an exemption type.
  if (Number.isFinite(assessment.Total_exemptions_value) && assessment.Total_exemptions_value > 0) {
    await writeJson('tax_exemption', {
      tax_year: Number(assessment.Assessment_year),
      exemption_value: assessment.Total_exemptions_value,
    })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
    await link('tax_exemption_has_source_http_request', 'tax_exemption', rollSource)
  }
  await writeJson('tax_authority', {
    authority_name: 'County of San Diego',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_authority_has_source_http_request', 'tax_authority', rollSource)
  await link('property_has_tax', 'property', 'tax')
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  await link('file_has_source_http_request', 'file', rollSource)
  await link('tax_has_source_http_request', 'tax', rollSource)
}
