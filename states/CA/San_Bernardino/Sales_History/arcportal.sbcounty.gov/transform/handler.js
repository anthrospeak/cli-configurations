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
  return {
    street_number: text(number),
    street_pre_directional_text: /^(N|S|E|W|NE|NW|SE|SW)$/.test(text(direction))
      ? text(direction)
      : null,
    street_name: street && !/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(street) ? street : null,
    street_suffix_type: suffixes.find((s) => s.toUpperCase() === type) ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const report = JSON.parse(await readCapture('report'))
  const { url, json } = input.source_http_request
  const apn = json.apn
  const p = report.parcelMainData[0]
  if (
    !/^\d{9}0000$/.test(apn) ||
    !p ||
    report.parcelMainData.some((row) => row.f_PARCEL_NBR !== apn)
  ) {
    throw Error('Report parcel mismatch')
  }
  const req = await source('report')
  const publicText = (value) => (/protected|gov\.? code/i.test(value) ? null : text(value))
  const homes = (report.sfrCharacteristicsList ?? []).filter(
    (row) => row.sfr_SFRS_PARCEL_NBR === apn && !text(row.sfr_SFRS_THRU),
  )
  const home = homes.length === 1 ? homes[0] : null
  const year = text(home?.sfr_SFRS_CONST_YEAR)
  const parcel_identifier = apn.slice(0, 9)
  const lands = (report.landCharacteristicsList ?? []).filter(
    (row) => row.lc_LAND_PARCEL_NBR === apn && !text(row.lc_LAND_THRU),
  )
  const land = lands.length === 1 ? lands[0] : null
  const tract = p.p_LEGL_TRC_MAP_IND === 'T' && publicText(p.p_LEGL_TRACT)
  const residential = /^0510\s*\|\s*SFR$/i.test(text(p.p_USE_CODE))
  await writeJson('property', {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: publicText(p.p_LEGL_LEGAL_DESC),
    ...(residential && { property_usage_type: 'Residential', number_of_units: 1 }),
    ...(home && Number(home.sfr_SFRS_SIZE) > 0 && { build_status: 'Improved' }),
    ...(/^[12]\d{3}$/.test(year) && { property_structure_built_year: Number(year) }),
    ...(tract && { subdivision: 'Tract ' + tract }),
    zoning: publicText(land?.lc_LAND_ZONING),
  })
  await writeJson(
    'normalized_address',
    address(
      p.f_STREET_NBR,
      p.f_STREET_DIR,
      p.f_STREET_NAME,
      p.f_STREET_SUFF,
      p.f_CITY,
      p.f_ZIP_CODE,
    ),
  )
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
  // Multiple owners and historical conversion rows can describe the same
  // transfer. Use only explicit acquisitions or parcel transfer events.
  const dates = new Set()
  function addTransfer(value) {
    const parts = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text(value))
    if (!parts) return
    const date = parts[3] + '-' + parts[1] + '-' + parts[2]
    if (
      Number(parts[3]) > 0 &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date)
    )
      dates.add(date)
  }
  for (const owner of report.ownerHistoryList ?? []) addTransfer(owner.oh_AcquisitionDate)
  for (const event of report.parcelHistoryList ?? []) {
    if (
      event.ph_ParcelNumber === apn &&
      ['TOT', 'PRT'].includes(event.ph_EventGroup) &&
      /^TRANSFER\s*-/i.test(text(event.ph_TableData))
    )
      addTransfer(event.ph_EventDate)
  }
  if (!dates.size) throw Error('No dated ownership transfer')
  for (const [index, date] of [...dates].sort().reverse().entries()) {
    const name = index === 0 ? 'sales_history' : 'sales_history_' + (index + 1)
    await writeJson(name, { ownership_transfer_date: date })
    await link('sales_history_has_source_http_request', name, req)
  }
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
}
