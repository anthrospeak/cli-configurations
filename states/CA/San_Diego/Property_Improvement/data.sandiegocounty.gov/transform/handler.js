function permitType(record) {
  const scope = record.primary_scope_code || ''
  if (/photovoltaic|solar/i.test(scope)) return 'Solar'
  if (/re-?roof|roofing/i.test(scope)) return 'Roofing'
  if (/mechanical|HVAC/i.test(scope)) return 'MechanicalHVAC'
  if (/plumbing/i.test(scope)) return 'Plumbing'
  if (/electrical/i.test(scope)) return 'Electrical'
  if (/demolition/i.test(scope)) return 'Demolition'
  if (/^residential/i.test(record.record_category)) return 'ResidentialConstruction'
  if (/^commercial/i.test(record.record_category)) return 'CommercialConstruction'
  return 'GeneralBuilding'
}

function address(row) {
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(row.situs_zip?.trim())
  const direction = (value) => (/^(N|NE|E|SE|S|SW|W|NW)$/.test(value) ? value : null)
  const street = row.situs_street?.trim()
  const city = row.situs_community?.trim() || ''
  const suffix = row.situs_suffix?.trim()
  const known =
    /^(AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|RD|SQ|ST|TER|TRL|WAY|PLZ|PT|VW|WALK|PATH|ROW|CV|RUN|VIS|GLN)$/
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: /^[A-Z '\-]+$/.test(city) ? city : null,
    street_number: row.situs_address > 0 ? String(row.situs_address) : null,
    street_name: street && !/\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ? street : null,
    street_pre_directional_text: direction(row.situs_pre_dir),
    street_post_directional_text: direction(row.situs_post_dir),
    street_suffix_type: known.test(suffix) ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: row.situs_suite?.trim() || null,
    route_number: null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const where = request('parcel').multiValueQueryString.where[0]
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', address(row))
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  const permits = JSON.parse(await readCapture('permits'))
  const parcel = request('permits').multiValueQueryString.parcel_number[0]
  if (parcel.replace(/-/g, '') !== row.apn || permits.length !== 1)
    throw Error('Missing permits or parcel mismatch')
  const permitsSource = await source('permits')
  await writeJson('parcel', { parcel_identifier: row.apn })
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  const statuses = {
    Completed: 'Completed',
    Issued: 'Permitted',
    Cancelled: 'Cancelled',
    Canceled: 'Cancelled',
    'On Hold': 'OnHold',
    'In Review': 'Planned',
  }
  const permit = permits[0]
  const expected = request('permits').multiValueQueryString.record_id?.[0]
  if (
    permit.parcel_number !== parcel ||
    permit.record_type !== 'Building' ||
    !permit.record_id ||
    (expected && expected !== permit.record_id)
  )
    throw Error('Building permit mismatch')
  const name = 'property_improvement'
  await writeJson(name, {
    permit_number: permit.record_id,
    permit_issue_date: permit.issued_date?.slice(0, 10) || null,
    application_received_date: permit.open_date?.slice(0, 10) || null,
    improvement_type: permitType(permit),
    improvement_status: statuses[permit.record_status] ?? null,
    contractor_type: null,
    completion_date: null,
  })
  await link('parcel_has_property_improvement', 'parcel', name)
  await link('property_improvement_has_address', name, 'normalized_address')
  await link('property_improvement_has_source_http_request', name, permitsSource)
}
