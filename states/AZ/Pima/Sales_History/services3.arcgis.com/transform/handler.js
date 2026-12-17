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
  const records = features(JSON.parse(await readCapture('sales')))
  const sales = records
    .map((f) => f.attributes)
    .filter(
      (r) =>
        !/problem deed|multiple parcel|multi-parcel|bulk sale/i.test(
          [r.PropertyType, r.ValidationDescription].join(' '),
        ) &&
        r.PartialInterest === 'No' &&
        r.PersonalProperty === 'No' &&
        Number.isFinite(r.SalePrice) &&
        r.SalePrice > 0 &&
        Number.isSafeInteger(r.RecordingDate) &&
        r.RecordingDate > 0,
    )
    .sort((a, b) => b.RecordingDate - a.RecordingDate || a.OBJECTID - b.OBJECTID)
  if (!sales.length) throw Error('No supported full-interest priced affidavit')
  const id = sales[0].PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id) || records.some((f) => f.attributes.PARCEL !== id))
    throw Error('Sale parcel mismatch')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  const seen = new Set()
  for (const row of sales) {
    const previousUnit = address.unit
    checkStreet(address, row.ADDRESS)
    if (seen.size && address.unit !== previousUnit) throw Error('Multiple units in sales')
    if (
      row.ZIP?.trim() &&
      address.ZIPCODE &&
      row.ZIP.trim().split('-')[0] !== String(address.ZIPCODE)
    )
      // Street, unit and APN agree. Leave a disputed postal code unset.
      address.ZIPCODE = null
    const stamp = new Date(row.RecordingDate).toISOString().slice(0, 10)
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.SaleDate) ||
      row.SaleDate > stamp.slice(0, 7) ||
      seen.has(row.OBJECTID)
    )
      throw Error('Invalid or duplicate sales affidavit')
    seen.add(row.OBJECTID)
  }
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: sales[0].PropertyType === 'Single Family' ? 'SingleFamily' : 'LandParcel',
  })
  await writeJson('normalized_address', normalize(address))
  await writeJson('location', {
    latitude: address.LAT,
    longitude: address.LON,
    township: null,
    range: null,
    section: null,
    block: null,
  })
  await writeJson('file', {
    name: 'Pima County Assessor affidavits of sales via Tucson GIS',
    original_url:
      'https://services3.arcgis.com/9coHY2fvuFjG9HQX/arcgis/rest/services/Sold_Parcels/FeatureServer/0/query' +
      '?where=PARCEL%3D%27' +
      id +
      '%27&outFields=OBJECTID%2CPARCEL%2CADDRESS%2CSalePrice%2CRecordingDate%2CSaleDate%2CPropertyType%2CDeed%2CZIP%2CPartialInterest%2CPersonalProperty%2CValidationDescription&returnGeometry=false&f=json',
  })
  for (const key of ['address', 'location', 'file']) {
    await writeRelationship({
      type: 'property_has_' + key,
      name: 'rel_property_' + key,
      from: 'property',
      to: key === 'address' ? 'normalized_address' : key,
    })
  }
  for (const [index, row] of sales.entries()) {
    const name = 'sales_history_' + index
    // SaleDate only identifies the month. Recording can be in a later month.
    await writeJson(name, {
      ownership_transfer_date: null,
      purchase_price_amount: row.SalePrice,
    })
    await writeRelationship({
      type: 'sales_history_has_file',
      name: 'rel_file_' + name,
      from: name,
      to: 'file',
    })
    await writeRelationship({
      type: 'property_has_sales_history',
      name: 'rel_property_' + name,
      from: 'property',
      to: name,
    })
  }
}
