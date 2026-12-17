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
  // Earlier assessment captures carry only structured street fields.
  // In that format a single primary point is required.
  if (Object.hasOwn(row, 'ADDRESS')) checkStreet(row, row.ADDRESS)
  else if (rows.length !== 1 || row.ADR_PRIM !== 'Y' || !row.ZIPCODE || !row.ZIPCITY)
    throw Error('Ambiguous historical site')
  normalize(row)
  return row
}

// City of Tucson's Year Built of Structure layer joins the Pima Assessor's
// 2011 residential and commercial records to parcel boundaries. This
// documents a historical building, without implying that it still stands.
function building(data) {
  const rows = data.features
  if (data.error || data.exceededTransferLimit || rows?.length !== 1)
    throw Error('Expected one assessed building record')
  const row = rows[0].attributes
  if (
    !/^\d{8}[A-Z0-9]$/.test(row.PARCEL) ||
    !Number.isInteger(row.YR_BUILD) ||
    row.YR_BUILD < 1800 ||
    row.YR_BUILD > 2011
  )
    throw Error('No historical year built for this parcel')
  return row
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const row = building(JSON.parse(await readCapture('year-built')))
  const id = row.PARCEL
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_legal_description_text: null,
    property_structure_built_year: row.YR_BUILD,
  })
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('normalized_address', normalize(address))
  await writeJson('property_improvement', {
    improvement_type: 'GeneralBuilding',
    improvement_status: null,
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
