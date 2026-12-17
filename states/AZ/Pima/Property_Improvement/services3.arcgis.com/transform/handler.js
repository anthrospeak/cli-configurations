function normalize(row) {
  const text = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const suffix = text(row.AD_SUFFIX)
  const suffixes = {
    RD: 'Rd',
    ST: 'St',
    AV: 'Ave',
    AVE: 'Ave',
    BL: 'Blvd',
    BLVD: 'Blvd',
    DR: 'Dr',
    WY: 'Way',
    WAY: 'Way',
    LN: 'Ln',
    CT: 'Ct',
    PL: 'Pl',
    CI: 'Cir',
    CIR: 'Cir',
    TR: 'Trl',
    TRL: 'Trl',
    LP: 'Loop',
    PKWY: 'Pkwy',
    HY: 'Hwy',
    HWY: 'Hwy',
  }
  const dir = (value) => (/^(N|S|E|W|NE|NW|SE|SW)$/.test(text(value)) ? text(value) : null)
  const city = text(row.ZIPCITY)
  const street = text(row.AD_STREET)
  if (!street || /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(street)) throw Error('Ambiguous street name')
  return {
    street_number: text(row.STREET_NO),
    street_name: street,
    street_pre_directional_text: dir(row.STREET_DIR),
    street_post_directional_text: dir(row.SUFFIX_DIR),
    street_suffix_type: suffixes[suffix] ?? null,
    unit_identifier: null,
    route_number: null,
    city_name: city && /^[A-Z '\-]+$/.test(city) ? city : null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: /^[1-9]\d{4}$/.test(row.ZIPCODE) ? String(row.ZIPCODE) : null,
    plus_four_postal_code: null,
  }
}

async function primaryAddress(readCapture, id) {
  const rows = JSON.parse(await readCapture('addresses')).features.map((f) => f.attributes)
  const primary = rows.length === 1 ? rows : rows.filter((row) => row.ADR_PRIM === 'Y')
  if (primary.length !== 1 || primary[0].PARCEL !== id) throw Error('No unique primary address')
  return primary[0]
}

// Tucson republishes Pima's residential appraisal records. Only use a unique
// assessed dwelling with a construction year, never a permit or inspection date.
function dwelling(data) {
  const rows = data.features
  if (data.error || data.exceededTransferLimit || rows?.length !== 1)
    throw Error('Expected one Pima residential appraisal')
  const row = rows[0].attributes
  if (
    !/^\d{8}[A-Z0-9]$/.test(row.PARCEL) ||
    row.DATASOURCE !== 'Residential (MAS)' ||
    !Number.isInteger(row.YEAR) ||
    row.YEAR < 1800 ||
    row.YEAR > 2024 ||
    !(row.SQFT > 0)
  )
    throw Error('Missing assessed dwelling or year built')
  return row
}

export async function handler({ readCapture, writeJson, writeRelationship }) {
  const row = dwelling(JSON.parse(await readCapture('dwelling')))
  const id = row.PARCEL
  const address = await primaryAddress(readCapture, id)
  await writeJson('property', {
    parcel_identifier: id,
    property_type: row.SPT_DESC?.trim() === 'RES SINGLE FAM' ? 'SingleFamily' : 'Building',
    property_legal_description_text: row.legal_desc?.trim() || null,
    property_structure_built_year: row.YEAR,
  })
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('normalized_address', normalize(address))
  // The appraisal records the completed dwelling, without a permit or exact day.
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  })
  for (const from of ['property', 'parcel']) {
    await writeRelationship({
      type: from + '_has_property_improvement',
      name: 'rel_' + from + '_improvement',
      from,
      to: 'property_improvement',
    })
  }
  await writeRelationship({
    type: 'property_improvement_has_address',
    name: 'rel_improvement_address',
    from: 'property_improvement',
    to: 'normalized_address',
  })
}
