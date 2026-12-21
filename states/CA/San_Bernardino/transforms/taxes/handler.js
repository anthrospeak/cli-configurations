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
  // Assessments only. Exclude supplement deltas and foreign parcels.
  // Detect conflicting years before writing any part of the group.
  function amount(value) {
    const raw = text(value)
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) return null
    const n = Number(raw.replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  if (!Array.isArray(report.rollValueHistoryList)) return reject('INVALID_ASSESSMENT_HISTORY')
  if (!report.rollValueHistoryList.length) return skip('NO_ASSESSMENT_HISTORY')
  const years = new Map()
  for (const row of report.rollValueHistoryList) {
    if (typeof row?.rvh_ParcelNumber !== 'string') return reject('INVALID_ASSESSMENT_PARCEL')
    if (row.rvh_ParcelNumber !== apn) continue
    if (!['NO', 'YES'].includes(row.rvh_Supplement)) return reject('INVALID_ASSESSMENT_TYPE')
    const year = text(row.rvh_RollYear)
    if (!/^(?:18|19|20)\d{2}$/.test(year)) return reject('INVALID_ASSESSMENT_YEAR')
    const total = amount(row.rvh_TotalValue),
      net = amount(row.rvh_NetValue)
    if (net == null || total == null) return reject('INVALID_ASSESSMENT_VALUE')
    if (years.has(year)) return reject('AMBIGUOUS_ANNUAL_ASSESSMENT')
    years.set(year, { row, total, net })
  }
  if (!years.size) return reject('ASSESSMENT_PARCEL_MISMATCH')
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
  let latestYear
  let latestExemption
  for (const [year, { row, total, net }] of years) {
    const homeowner = amount(row.rvh_HOXValue),
      special = amount(row.rvh_SpecialExemptionsValue)
    const name = 'tax_' + year
    await writeJson(name, {
      tax_year: Number(year),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
      property_building_amount: amount(row.rvh_ImprovementValue),
      property_land_amount: amount(row.rvh_LandValue),
      property_assessed_value_amount: total,
      property_taxable_value_amount: net,
      property_exemption_amount: homeowner == null || special == null ? null : homeowner + special,
    })
    if (homeowner > 0) {
      const exemption = 'tax_exemption_' + year
      await writeJson(exemption, {
        tax_year: Number(year),
        exemption_value: homeowner,
        // HOX is the assessor's homeowner exemption. No legal subtype is given.
        exemption_type: null,
        taxable_value_amount: net,
      })
      if (!latestExemption || year > latestExemption.year)
        latestExemption = { year, name, exemption }
      await link('tax_exemption_has_source_http_request', exemption, req)
    }
    if (!latestYear || year > latestYear) latestYear = year
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    await link('tax_has_source_http_request', name, req)
  }
  // The Tax group permits just one direct exemption link. Each annual
  // exemption also carries its own year, taxable value and report link.
  if (latestExemption)
    await link('tax_has_exemptions', latestExemption.name, latestExemption.exemption)
  if (/\|\s*ASSESSED BY COUNTY$/i.test(p.p_TAX_STATUS)) {
    await writeJson('tax_authority', {
      authority_name: 'San Bernardino County',
      authority_category: 'County',
      authority_account_identifier: null,
    })
    await link('property_has_tax_authority', 'property', 'tax_authority')
    await link('tax_has_authority', 'tax_' + latestYear, 'tax_authority')
    await link('tax_authority_has_source_http_request', 'tax_authority', req)
  }
}
