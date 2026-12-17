// Compare the complete site, retaining all directional and unit tokens.
function sameSite(site, row) {
  const normalize = (s) =>
    s
      .toUpperCase()
      .replace(/[,.]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\bCALIFORNIA (?=\d{5}(?:-\d{4})?$)/, 'CA ')
      .replace(/\bAREA (?=CA \d{5}(?:-\d{4})?$)/, '')
      .replace(/\b(?:UNIT|SUITE|APT)\b\s*|#\s*/g, '#')

      .replace(
        /\b(DRIVE|STREET|COURT|PLACE|AVENUE|ROAD|LANE|BOULEVARD|CIRCLE|PARKWAY|TERRACE|TRAIL|HIGHWAY)\b/g,
        (s) =>
          ({
            DRIVE: 'DR',
            STREET: 'ST',
            COURT: 'CT',
            PLACE: 'PL',
            AVENUE: 'AVE',
            ROAD: 'RD',
            LANE: 'LN',
            BOULEVARD: 'BLVD',
            CIRCLE: 'CIR',
            PARKWAY: 'PKWY',
            TERRACE: 'TER',
            TRAIL: 'TRL',
            HIGHWAY: 'HWY',
          })[s],
      )
  const expected = [
    row.situs_address,
    row.situs_pre_dir,
    row.situs_street,
    row.situs_suffix,
    row.situs_post_dir,
    row.situs_suite?.trim() ? '#' + row.situs_suite.trim() : null,
    row.situs_community,
    'CA',
    /\d{5}-\d{4}$/.test(site) ? row.situs_zip?.trim() : row.situs_zip?.slice(0, 5),
  ]
    .filter(Boolean)
    .join(' ')
  return normalize(site) === normalize(expected)
}

function permitType(record) {
  const scope = record.primary_scope_code || ''
  if (/photovoltaic|solar/i.test(scope)) return 'Solar'
  if (/re-?roof|roofing/i.test(scope)) return 'Roofing'
  if (/mechanical|HVAC/i.test(scope)) return 'MechanicalHVAC'
  if (/plumbing/i.test(scope)) return 'Plumbing'
  if (/electrical/i.test(scope)) return 'Electrical'
  if (/demolition/i.test(scope)) return 'Demolition'
  return null
}

function address(row) {
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const dir = (v) => {
    if (!clean(v)) return null
    if (!/^(N|NE|E|SE|S|SW|W|NW)$/.test(clean(v))) throw Error('Unsupported situs direction')
    return clean(v)
  }
  const suffix = clean(row.situs_suffix)
  const placeholder =
    /^(?:UNKNOWN|NONE|NULL|N\/?A|VACANT|NO (?:SITUS|ADDRESS)|UNASSIGNED|UNNAMED|TBD|0+)$/i
  if (
    !Number.isInteger(row.situs_address) ||
    row.situs_address <= 0 ||
    !street ||
    !/[A-Z]/i.test(street) ||
    placeholder.test(street) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !zip ||
    !/^9[12]/.test(zip[1]) ||
    clean(row.situs_fraction) ||
    clean(row.situs_building) ||
    clean(row.nucleus_situs_thru_fractn) ||
    (row.nucleus_situs_from_nbr && row.nucleus_situs_from_nbr !== row.situs_address) ||
    (row.nucleus_situs_thru_nbr && row.nucleus_situs_thru_nbr !== row.situs_address) ||
    (unit && placeholder.test(unit))
  )
    throw Error('Missing or ambiguous parcel situs')
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
    street_name: street,
    street_pre_directional_text: dir(row.situs_pre_dir),
    street_post_directional_text: dir(row.situs_post_dir),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}

function requestFor(input, name) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (hits.length !== 1 || hits[0].request.method !== 'GET' || !input.capture_documents[name])
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    throw Error('Invalid parcel source')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const siteAddress = address(row)
  const permits = JSON.parse(await readCapture('permits'))
  const permit = permits[0]
  const lookup = request('permits')
  if (
    lookup.url !== 'https://data.sandiegocounty.gov/resource/red2-qccu.json' ||
    !Array.isArray(permits) ||
    permits.length !== 1 ||
    !/^PDS[A-Z0-9-]+$/.test(permit.record_id) ||
    lookup.multiValueQueryString.record_id?.join() !== permit.record_id ||
    permit.record_type !== 'Building' ||
    !/^\d{3}-\d{3}-\d{2}-\d{2}$/.test(permit.parcel_number) ||
    permit.parcel_number.replace(/-/g, '') !== row.apn ||
    !sameSite([permit.street_address, permit.city, permit.state, permit.zip_code].join(' '), row)
  )
    throw Error('Building record, parcel or site mismatch')
  const date = (value) => {
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ||
      !Number.isFinite(Date.parse(value + 'Z')) ||
      new Date(value + 'Z').toISOString().slice(0, 10) !== value.slice(0, 10) ||
      Date.parse(value.slice(0, 10)) > Date.now()
    )
      throw Error('Invalid PDS date')
    return value.slice(0, 10)
  }
  const opened = date(permit.open_date),
    issued = permit.issued_date ? date(permit.issued_date) : null
  if (issued && issued < opened) throw Error('Issue predates application')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  const permitsSource = await source('permits')
  await writeJson('parcel', { parcel_identifier: row.apn })
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  const statuses = {
    Completed: 'Completed',
    Issued: 'Permitted',
    Cancelled: 'Cancelled',
    Canceled: 'Cancelled',
    'On Hold': 'OnHold',
  }
  const name = 'property_improvement'
  await writeJson(name, {
    permit_number: permit.record_id,
    permit_issue_date: issued,
    application_received_date: opened,
    improvement_type: permitType(permit),
    improvement_status: statuses[permit.record_status] ?? null,
    contractor_type: null,
    completion_date: null,
  })
  await link('parcel_has_property_improvement', 'parcel', name)
  await link('property_improvement_has_address', name, 'normalized_address')
  await link('property_improvement_has_source_http_request', name, permitsSource)
}
