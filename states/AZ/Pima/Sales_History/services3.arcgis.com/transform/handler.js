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

export async function handler({ readCapture, writeJson, writeRelationship }) {
  const { features } = JSON.parse(await readCapture('sales'))
  const sales = features
    .map((f) => f.attributes)
    .filter((r) => r.SalePrice > 0 && Number.isFinite(r.RecordingDate))
    .sort((a, b) => b.RecordingDate - a.RecordingDate || a.OBJECTID - b.OBJECTID)
  if (!sales.length) throw Error('No priced, recorded affidavit')
  const id = sales[0].PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id) || sales.some((r) => r.PARCEL !== id))
    throw Error('Sale parcel mismatch')
  const address = await primaryAddress(readCapture, id)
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
      '%27&outFields=%2A&returnGeometry=false&f=json',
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
    // SaleDate only identifies the month. Use the jurisdiction's exact recording date.
    await writeJson(name, {
      ownership_transfer_date: new Date(row.RecordingDate).toISOString().slice(0, 10),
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
