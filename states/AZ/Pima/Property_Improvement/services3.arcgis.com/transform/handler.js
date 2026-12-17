// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim(),
  )
}

function normalize(row) {
  const text = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const suffix = text(row.AD_SUFFIX)
  const suffixes = {
    RD: 'Rd',
    TE: 'Ter',
    TER: 'Ter',
    PW: 'Pkwy',
    BV: 'Blvd',
    LOOP: 'Loop',
    SQ: 'Sq',
    CV: 'Cv',
    PT: 'Pt',
    PASS: 'Pass',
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
  function dir(value) {
    const token = text(value)
    if (token && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(token)) throw Error('Unknown street direction')
    return token
  }
  if (suffix && !Object.hasOwn(suffixes, suffix)) throw Error('Unrecognized street type: ' + suffix)
  if (!/^[1-9]\d*[A-Z]?$/.test(text(row.STREET_NO))) throw Error('Missing street number')
  const city = text(row.ZIPCITY)
  const street = text(row.AD_STREET)
  if (
    !street ||
    !/[A-Z0-9]/.test(street) ||
    /^(UNKNOWN|NOT ASSIGNED|NONE|TBD|N\/A|UNASSIGNED|UNNAMED|VACANT)$/.test(street) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(street)
  )
    throw Error('Ambiguous street name')
  return {
    street_number: text(row.STREET_NO),
    street_name: street,
    street_pre_directional_text: dir(row.STREET_DIR),
    street_post_directional_text: dir(row.SUFFIX_DIR),
    street_suffix_type: suffixes[suffix] ?? null,
    unit_identifier: row.unit ?? null,
    route_number: null,
    city_name: city && /^[A-Z '\-]+$/.test(city) ? city : null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: /^[1-9]\d{4}$/.test(row.ZIPCODE) ? String(row.ZIPCODE) : null,
    plus_four_postal_code: null,
  }
}

function features(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or incomplete Pima features')
  return data.features
}

function checkStreet(row, raw, separateUnit) {
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase()
      .replace(/\./g, '')
      .replace(/\s+/g, ' ')
  const components = [row.STREET_NO, row.STREET_DIR, row.AD_STREET, row.AD_SUFFIX, row.SUFFIX_DIR]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const line = clean(raw)
  const suffix = line.slice(components.length)
  const unit = /^(?:,?\s+)(?:UNIT\s*|APT\s*|STE\s*|SUITE\s*|#\s*)([A-Z0-9-]+)$/.exec(suffix)?.[1]
  const explicit = clean(separateUnit).replace(/^(?:UNIT |APT |STE |SUITE |#\s*)/, '')
  if (
    !line.startsWith(components) ||
    (suffix && !unit) ||
    (explicit && !/^[A-Z0-9-]+$/.test(explicit)) ||
    (explicit && unit && explicit !== unit) ||
    (row.unit && (unit || explicit) !== row.unit)
  )
    throw Error('Street or unit conflicts with Pima address')
  row.unit = unit || explicit || null
}

async function primaryAddress(readCapture, id) {
  const rows = features(JSON.parse(await readCapture('addresses'))).map((f) => f.attributes)
  if (typeof id !== 'string' || !/^\d{8}[A-Z0-9]$/.test(id) || rows.some((r) => r.PARCEL !== id))
    throw Error('Address parcel mismatch')
  const primary = rows.length === 1 ? rows : rows.filter((row) => row.ADR_PRIM === 'Y')
  if (primary.length !== 1) throw Error('No unique primary address')
  const row = primary[0]
  checkStreet(row, row.ADDRESS)
  normalize(row)
  return row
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
    !Number.isFinite(row.SQFT) ||
    row.SQFT <= 0
  )
    throw Error('Missing assessed dwelling or year built')
  return row
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const row = dwelling(JSON.parse(await readCapture('dwelling')))
  const id = row.PARCEL
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  checkStreet(address, row.SITE_ADDRESS)
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_usage_type: 'Residential',
    build_status: 'Improved',
    subdivision: plat(row.legal_desc)?.[1] ?? null,
    property_legal_description_text: row.legal_desc?.trim() || null,
    property_structure_built_year: row.YEAR,
  })
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('normalized_address', normalize(address))
  // The appraisal records the completed dwelling, without a permit or exact day.
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction',
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  })
  // SQFT is an appraisal measure. The source does not establish finish or
  // interior/exterior classification, which are mandatory for a layout.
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
