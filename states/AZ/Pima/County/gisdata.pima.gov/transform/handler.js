// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim(),
  )
}

function property(row) {
  const legal = [row.LEGAL1, row.LEGAL2, row.LEGAL3, row.LEGAL4, row.LEGAL5]
    .map((line) => line?.trim())
    .filter(Boolean)
    .join(' ')
  const description = legal || row.LEGAL?.trim() || null
  return {
    parcel_identifier: row.PARCEL,
    subdivision: plat(description)?.[1] ?? null,
    property_legal_description_text: description,
    property_type: 'LandParcel',
  }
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const records = features(JSON.parse(await readCapture('parcel')))
  if (records.length !== 1) throw Error('Expected exactly one parcel')
  const row = records[0].attributes
  const id = row.PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Missing Pima parcel identifier')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  if (row.ADDRESS_OL?.trim()) checkStreet(address, row.ADDRESS_OL)
  const details = property(row)
  const description = plat(details.property_legal_description_text)
  await writeJson('property', { ...details, zoning: row.CURZONE_OL?.trim() || null })

  async function attach(name, value) {
    await writeJson(name, value)
    await writeRelationship({
      type: 'property_has_' + name,
      name: 'rel_property_' + name,
      from: 'property',
      to: name,
    })
  }
  await writeJson('normalized_address', normalize(address))
  await writeRelationship({
    type: 'property_has_address',
    name: 'rel_property_address',
    from: 'property',
    to: 'normalized_address',
  })
  await attach('parcel', { parcel_identifier: id })
  // The address point and the parcel centroid are different observations.
  if (Number.isFinite(address.LAT) && Number.isFinite(address.LON)) {
    await writeJson('geometry_address', { latitude: address.LAT, longitude: address.LON })
    await writeRelationship({
      type: 'normalized_address_has_geometry',
      name: 'rel_address_geometry',
      from: 'normalized_address',
      to: 'geometry_address',
    })
  }
  {
    const trs = /^(\d\d)(\d\d)(\d\d)([EW])$/.exec(row.TRS_OL)
    await attach('location', {
      latitude: row.LAT ?? null,
      longitude: row.LON ?? null,
      lot: row.LOT_R?.trim() || description?.[2] || null,
      township: trs?.[1] ?? null,
      range: trs ? trs[2] + trs[4] : null,
      section: trs?.[3] ?? null,
      block: description?.[3] ?? null,
    })
  }
  if (row.GISACRES > 0) {
    await attach('lot', {
      lot_size_acre: row.GISACRES,
      lot_area_sqft: Math.round(row.GISACRES * 43560) || null,
      lot_type:
        row.GISACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
  }
  if (/^(19|20)\d{2}$/.test(row.TAXYR) && Number.isFinite(row.FCV) && row.FCV >= 0) {
    await attach('tax', {
      tax_year: Number(row.TAXYR),
      property_market_value_amount: row.FCV,
      // Limited net value is the net tax base, distinct from full cash value.
      ...(Number.isFinite(row.LIMNET) && row.LIMNET >= 0
        ? { property_taxable_value_amount: row.LIMNET }
        : {}),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
  }
}
