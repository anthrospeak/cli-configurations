export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  const features = JSON.parse(await readCapture('parcel')).features
  const row = features[0].attributes
  const id = row.PARCEL_ID
  if (features.length !== 1 || +row.CO_NO !== 63 || !/^\d{18}$/.test(id) ||
      request.multiValueQueryString.where[0] !== "CO_NO=63 AND PARCEL_ID='" + id + "'") {
    throw Error('Parcel mismatch')
  }
  // DOR 001 is single family. The roll reports a building year, not a permit or completion day.
  if (row.DOR_UC !== '001' || +row.NO_BULDNG !== 1 || !(row.TOT_LVG_AR > 0) ||
      !Number.isInteger(row.ACT_YR_BLT) || row.ACT_YR_BLT < 1800 || !(row.ACT_YR_BLT <= row.ASMNT_YR)) {
    throw Error('Expected one single-family building with an actual year built and living area')
  }
  const site = address(row.PHY_ADDR1, row.PHY_CITY + ' FL ' + row.PHY_ZIPCD)
  if (!site.street_number || !site.street_name || !site.postal_code) throw Error('Incomplete building address')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await writeJson('address', site)
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_legal_description_text: row.S_LEGAL?.trim() || null,
    property_usage_type: 'Residential',
    property_structure_built_year: row.ACT_YR_BLT,
  })
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  for (const entity of ['property_improvement', 'parcel', 'property']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  }
}

function address(line, cityZip) {
  const city = /^(.+?)[ ,]+FL[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.toUpperCase())
  const parts = line.trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = ['St', 'Ave', 'Blvd', 'Cir', 'Ct', 'Dr', 'Hwy', 'Ln', 'Pkwy', 'Pl', 'Rd', 'Ter', 'Trl', 'Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city?.[1] || null, postal_code: city?.[2] || null, plus_four_postal_code: city?.[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: parts.some(p => direction.test(p)) ? null : parts.join(' ') || null,
    street_suffix_type: suffix || null, unit_identifier: null, route_number: null,
  }
}
