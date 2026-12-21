const text = (value) => String(value ?? '').trim() || null

function address(number, direction, name, suffix, city, zip) {
  const street = text(name)?.toUpperCase()
  const town = text(city)?.toUpperCase()
  const type = text(suffix)?.toUpperCase()
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(zip))
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    )
  const typeCode = suffixes.find((s) => s.toUpperCase() === type)
  const dir = text(direction)?.toUpperCase() ?? null
  const missing =
    /^(?:UNKNOWN|UNASSIGNED|NONE|NULL|N\/?A|NOT AVAILABLE|VACANT|NO ADDRESS|UNNAMED|TBD|PRIVATE|ADDRESS NOT ASSIGNED)$|PROTECTED|GOV\.? CODE/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(text(number) ?? '') ||
    !street ||
    !/[A-Z0-9]/.test(street) ||
    missing.test(street) ||
    /#|\b(?:APT|UNIT|SUITE|STE|E|N|NE|NW|S|SE|SW|W)\b/.test(street) ||
    (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
    (type && !typeCode) ||
    !town ||
    !/^[A-Z][A-Z '-]*$/.test(town) ||
    missing.test(town) ||
    !postal ||
    !/^9[0-6]\d{3}$/.test(postal[1])
  )
    return null
  return {
    street_number: text(number),
    street_pre_directional_text: dir,
    street_name: street,
    street_suffix_type: typeCode ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, skip, reject }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const captures = input.captures?.captures
  const capture = captures?.[0]
  const selector = input.captures?.request_identifier
  if (captures?.length !== 1 || capture?.name !== 'report' || !capture.request)
    return reject('INVALID_REPORT_CAPTURE')
  const raw = await readCapture('report')
  let report
  try {
    report = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_REPORT_JSON')
    throw error
  }
  const { url, method, json } = capture.request
  const p = report?.parcelMainData?.[0]
  const apn = p?.f_PARCEL_NBR
  if (
    method !== 'POST' ||
    url !== 'https://arcportal.sbcounty.gov:2031/api/SQLData/SQLGatherParcelReportDataFromAPN' ||
    !Array.isArray(report?.parcelMainData) ||
    report.parcelMainData.length !== 1 ||
    typeof apn !== 'string' ||
    !/^\d{9}0000$/.test(apn) ||
    apn !== json?.apn ||
    (selector != null && selector !== apn && selector !== apn.slice(0, 9))
  )
    return reject('REPORT_CAPTURE_MISMATCH')
  // Street fractions, qualifiers and unit identifiers cannot be silently
  // discarded. The legal unit may not be a postal unit.
  if (
    p.f_ADDR_TYPE !== 'ST' ||
    p.f_STATE !== 'CA' ||
    [p.f_STREET_FRA, p.f_STREET_QUAL, p.p_LEGL_UNIT, p.f_UNIT, p.f_UNIT_NBR, p.f_APT].some(text)
  )
    return reject('UNSUPPORTED_SITUS_OR_UNIT')
  const situs = address(
    p.f_STREET_NBR,
    p.f_STREET_DIR,
    p.f_STREET_NAME,
    p.f_STREET_SUFF,
    p.f_CITY,
    p.f_ZIP_CODE,
  )
  if (!situs) return reject('MISSING_OR_AMBIGUOUS_SITUS')
  // Owner history rows have no parcel key. Use only the assessor's
  // dated, parcel-specific transfer events, including partial transfers.
  if (!Array.isArray(report.parcelHistoryList)) return reject('INVALID_PARCEL_HISTORY')
  const dates = new Set()
  let matched = false
  function transferDate(value) {
    const parts = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text(value))
    if (!parts) return
    const date = parts[3] + '-' + parts[1] + '-' + parts[2]
    if (
      /^(?:18|19|20)\d{2}$/.test(parts[3]) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date)
    )
      return date
  }
  for (const event of report.parcelHistoryList) {
    if (typeof event?.ph_ParcelNumber !== 'string') return reject('INVALID_EVENT_PARCEL')
    if (event.ph_ParcelNumber !== apn) continue
    matched = true
    if (typeof event.ph_EventGroup !== 'string' || !text(event.ph_EventGroup))
      return reject('INVALID_PARCEL_EVENT')
    if (!['TOT', 'PRT'].includes(event.ph_EventGroup)) continue
    if (!/^TRANSFER\s*-/i.test(text(event.ph_TableData))) return reject('INVALID_TRANSFER_EVENT')
    const date = transferDate(event.ph_EventDate)
    if (!date) return reject('INVALID_TRANSFER_DATE')
    dates.add(date)
  }
  if (!matched && report.parcelHistoryList.length) return reject('EVENT_PARCEL_MISMATCH')
  if (!dates.size) return skip('NO_QUALIFYING_TRANSFER')
  const publicText = (value) => (/protected|gov\.? code/i.test(value) ? null : text(value))
  for (const rows of [report.sfrCharacteristicsList, report.landCharacteristicsList]) {
    if (rows == null) continue
    if (
      !Array.isArray(rows) ||
      rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
    )
      return reject('INVALID_PARCEL_CHARACTERISTICS')
  }
  const homes = (report.sfrCharacteristicsList ?? []).filter(
    (row) => row.sfr_SFRS_PARCEL_NBR === apn && row.sfr_SFRS_THRU === '',
  )
  const home = homes.length === 1 ? homes[0] : null
  const year = text(home?.sfr_SFRS_CONST_YEAR)
  const parcel_identifier = apn.slice(0, 9)
  const lands = (report.landCharacteristicsList ?? []).filter(
    (row) => row.lc_LAND_PARCEL_NBR === apn && row.lc_LAND_THRU === '',
  )
  const land = lands.length === 1 ? lands[0] : null
  const tract = p.p_LEGL_TRC_MAP_IND === 'T' && publicText(p.p_LEGL_TRACT)
  const residential = /^0510\s*\|\s*SFR$/i.test(text(p.p_USE_CODE))
  const location = {
    township: null,
    range: null,
    section: null,
    block: publicText(p.p_LEGL_BLOCK),
    lot: publicText(p.p_LEGL_LOT),
  }
  const x = Number(p.p_CoordinateX),
    y = Number(p.p_CoordinateY)
  if (x >= -180 && x < 0 && y > 0 && y <= 90) Object.assign(location, { longitude: x, latitude: y })
  if (!location.lot && !location.block && location.longitude == null)
    return reject('MISSING_ASSESSOR_LOCATION')
  const req = 'source_http_request_report'
  await writeJson(req, capture.request)
  await link('source_http_request_has_source_document', req, input.capture_documents.report)
  await writeJson('property', {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: publicText(p.p_LEGL_LEGAL_DESC),
    ...(residential && { property_usage_type: 'Residential' }),
    ...(home && Number(home.sfr_SFRS_SIZE) > 0 && { build_status: 'Improved' }),
    ...(/^(?:18|19|20)\d{2}$/.test(year) && { property_structure_built_year: Number(year) }),
    ...(tract && { subdivision: 'Tract ' + tract }),
    zoning: publicText(land?.lc_LAND_ZONING),
  })
  await writeJson('normalized_address', situs)
  await writeJson('location', location)
  await writeJson('file', {
    name: 'San Bernardino County public assessor parcel report',
    original_url: url,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await link('property_has_file', 'property', 'file')
  for (const entity of ['property', 'normalized_address', 'location', 'file']) {
    await link(entity + '_has_source_http_request', entity, req)
  }
  for (const [index, date] of [...dates].sort().reverse().entries()) {
    const name = index === 0 ? 'sales_history' : 'sales_history_' + (index + 1)
    await writeJson(name, { ownership_transfer_date: date })
    await link('sales_history_has_source_http_request', name, req)
  }
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
}
