// SanGIS Parcels dictionary, NUCLEUS codes. Generalized assessor
// zoning can differ from the municipality's current zoning ordinance.
function parcelProperty(row) {
  const property = {
    parcel_identifier: row.apn,
    property_type: 'LandParcel',
    property_legal_description_text: row.legldesc?.trim() || null,
    subdivision: row.subname?.trim() || null,
    number_of_units: Number.isInteger(row.unitqty) && row.unitqty > 0 ? row.unitqty : null,
  }
  if (Number.isInteger(row.total_lvg_area) && row.total_lvg_area > 0 && row.total_lvg_area < 99999)
    property.build_status = 'Improved'

  const zones = {
    '00': 'Unzoned/other',
    10: 'Single family residential (R-1)',
    11: 'Restricted single family residential',
    20: 'Minor multiple (R-2)',
    21: 'Restricted minor multiple residential',
    30: 'Restricted multiple (R-3)',
    31: 'Restricted multi value',
    40: 'Multiple residential (R-4)',
    41: 'Restricted multiple residential',
    50: 'Restricted commercial',
    60: 'Commercial',
    70: 'Industrial (M-zoned)',
    80: 'Agricultural',
    90: 'Special and/or miscellaneous',
  }
  const zone = String(row.nucleus_zone_cd ?? '').trim()
  if (/^\d{2}$/.test(zone) && zones[zone])
    property.zoning = 'Assessor ' + zone + ' - ' + zones[zone]
  const use = String(row.nucleus_use_cd ?? '').trim()
  if (/^(109|11[0-9])$/.test(use)) property.property_usage_type = 'Residential'
  if (use === '115' || use === '119') property.structure_form = 'SingleFamilyDetached'
  return property
}

function address(row) {
  const fields = [
    'situs_street', 'situs_community', 'situs_suite', 'situs_zip',
    'situs_pre_dir', 'situs_post_dir', 'situs_suffix', 'situs_fraction', 'situs_building', 'nucleus_situs_thru_fractn',
  ]
  if (fields.some((key) => row[key] != null && typeof row[key] !== 'string'))
    return { reason: 'INVALID_SITUS_ADDRESS' }
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const pre = clean(row.situs_pre_dir) || null
  const post = clean(row.situs_post_dir) || null
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  if ((pre && !direction.test(pre)) || (post && !direction.test(post)))
    return { reason: 'INVALID_SITUS_DIRECTION' }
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
    return { reason: 'INVALID_SITUS_ADDRESS' }
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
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

function requestFor(input, name) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (hits.length !== 1 || hits[0].request.method !== 'GET' || !input.capture_documents[name])
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({ input, readCapture, writeJson, writeRelationship, skip, reject }) {
  const body = await readCapture('parcel')
  let data
  try {
    data = JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_CAPTURE_JSON')
    throw error
  }
  const row = data?.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    return reject('INVALID_PARCEL_CAPTURE')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    return reject('PARCEL_IDENTIFIER_MISMATCH')

  if ([row.legldesc, row.subname].some((v) => v != null && typeof v !== 'string'))
    return reject('INVALID_PROPERTY_DESCRIPTION')
  const siteAddress = address(row)
  if (siteAddress.reason) return reject(siteAddress.reason)
  const center = data.features[0].centroid
  if (
    !Number.isFinite(center?.x) ||
    !Number.isFinite(center?.y) ||
    data.spatialReference?.wkid !== 4326 ||
    query.multiValueQueryString.outSR?.join() !== '4326' ||
    center.x < -118 ||
    center.x > -116 ||
    center.y < 32 ||
    center.y > 34
  )
    return reject('INVALID_PARCEL_CENTROID')
  // SanGIS Master Property Record fields, documented in
  // https://geo.sandag.org/server/rest/directories/downloads/Parcels.pdf
  // DOCTYPE 1 is a grant deed. Date of record is the available transfer
  // date. This source supplies neither consideration nor closing date.
  if (!Object.hasOwn(row, 'doctype') || (row.doctype != null && typeof row.doctype !== 'string'))
    return reject('MISSING_DOCUMENT_TYPE')
  if (!row.doctype?.trim()) {
    if (!Object.hasOwn(row, 'docnmbr') || !Object.hasOwn(row, 'docdate'))
      return reject('INCOMPLETE_SALE_RECORD')
    if ([row.docnmbr, row.docdate].some((v) => v != null && (typeof v !== 'string' || v.trim())))
      return reject('MISSING_DOCUMENT_TYPE')
    return skip('NO_QUALIFYING_SALE')
  }
  if (!/^[A-Z0-9]$/.test(row.doctype)) return reject('INVALID_DOCUMENT_TYPE')
  if (row.doctype !== '1') return skip('NO_QUALIFYING_SALE')
  const doc = typeof row.docnmbr === 'string' ? row.docnmbr.trim() : ''
  const date = /^(\d{2})(\d{2})(\d{2})$/.exec(typeof row.docdate === 'string' ? row.docdate.trim() : '')
  if (!/^\d{6}$/.test(doc) || doc === '000000') return reject('INVALID_DEED_NUMBER')
  if (!date) return reject('INVALID_TRANSFER_DATE')
  // Support modern MMDDYY recordings only. Never shift a future date back
  // one century to try to make it fit.
  const recorded = '20' + date[3] + '-' + date[1] + '-' + date[2]
  const stamp = Date.parse(recorded)
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString().slice(0, 10) !== recorded ||
    stamp > Date.now()
  )
    return reject('INVALID_TRANSFER_DATE')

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
  await writeJson('property', parcelProperty(row))
  await writeJson('location', {
    longitude: center.x,
    latitude: center.y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: /^LOT\s+(\d+[A-Z]?)(?=\s|\*|\\|$)/i.exec(row.legldesc?.trim())?.[1] ?? null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', parcelSource)
  await link('property_has_source_http_request', 'property', parcelSource)

  await writeJson('file', {
    name: 'SanGIS assessor record for grant deed ' + doc + ' recorded ' + recorded,
    original_url:
      request('parcel').url +
      '?where=apn%3D%27' +
      row.apn +
      '%27&outFields=%2A&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  })
  await writeJson('sales_history', { ownership_transfer_date: recorded })
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
  await link('file_has_source_http_request', 'file', parcelSource)
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_source_http_request', 'sales_history', parcelSource)
}
