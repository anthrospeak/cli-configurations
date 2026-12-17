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
  const { json } = input.source_http_request
  const apn = json.apn
  const p = report.parcelMainData[0]
  if (
    !/^\d{9}0000$/.test(apn) ||
    !p ||
    report.parcelMainData.some((row) => row.f_PARCEL_NBR !== apn)
  ) {
    throw Error('Report parcel mismatch')
  }
  // Use the actual construction year on the active SFR, never the effective
  // valuation year, a roll change or an inferred permit/inspection date.
  const homes = report.sfrCharacteristicsList.filter(
    (row) => row.sfr_SFRS_PARCEL_NBR === apn && !text(row.sfr_SFRS_THRU),
  )
  if (homes.length !== 1) throw Error('Expected one current single-family dwelling')
  const home = homes[0]
  const year = text(home.sfr_SFRS_CONST_YEAR)
  if (!/^[12]\d{3}$/.test(year) || !(Number(home.sfr_SFRS_SIZE) > 0)) {
    throw Error('Missing residential construction year or size')
  }
  const req = await source('report')
  const parcel_identifier = apn.slice(0, 9)
  await writeJson('parcel', { parcel_identifier })
  await writeJson('property', {
    parcel_identifier,
    property_type: 'SingleFamily',
    property_structure_built_year: Number(year),
    property_legal_description_text: /protected|gov\.? code/i.test(p.p_LEGL_LEGAL_DESC)
      ? null
      : text(p.p_LEGL_LEGAL_DESC),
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
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  for (const entity of ['property_improvement', 'parcel', 'property', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, req)
  }
}
