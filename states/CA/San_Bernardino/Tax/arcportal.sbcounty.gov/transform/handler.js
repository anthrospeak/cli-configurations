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
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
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
  if (!/^\d{9}0000$/.test(apn) || !p || report.parcelMainData.some((row) => row.f_PARCEL_NBR !== apn)) {
    throw Error('Report parcel mismatch')
  }
  const req = await source('report')
  const publicText = (value) => (/protected|gov\.? code/i.test(value) ? null : text(value))
  await writeJson('property', {
    parcel_identifier: apn.slice(0, 9),
    property_type: 'LandParcel',
    property_legal_description_text: publicText(p.p_LEGL_LEGAL_DESC),
  })
  await writeJson(
    'normalized_address',
    address(p.f_STREET_NBR, p.f_STREET_DIR, p.f_STREET_NAME, p.f_STREET_SUFF, p.f_CITY, p.f_ZIP_CODE),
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
  // Roll values are assessments. The assessor does not report billed tax here.
  function amount(value) {
    const n = text(value)?.replace(/,/g, '')
    return /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : null
  }
  const years = new Set()
  for (const row of report.rollValueHistoryList) {
    if (row.rvh_ParcelNumber !== apn || row.rvh_Supplement !== 'NO') continue
    const year = text(row.rvh_RollYear)
    if (!/^[1-9]\d{3}$/.test(year) || years.has(year)) continue
    const total = amount(row.rvh_TotalValue)
    const net = amount(row.rvh_NetValue)
    if (net == null || total == null) continue
    const home = amount(row.rvh_HOXValue),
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
      property_exemption_amount: home == null || special == null ? null : home + special,
    })
    years.add(year)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    await link('tax_has_source_http_request', name, req)
  }
  if (!years.size) throw Error('No matching annual assessment')
}
