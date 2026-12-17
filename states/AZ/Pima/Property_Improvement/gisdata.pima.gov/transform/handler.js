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
  const parcel = JSON.parse(await readCapture('parcel')).features
  if (parcel?.length !== 1 || !/^\d{8}[A-Z0-9]$/.test(parcel[0].attributes.PARCEL)) {
    throw Error('Invalid permit parcel')
  }
  await writeJson('parcel', { parcel_identifier: parcel[0].attributes.PARCEL })
  const address = await primaryAddress(readCapture, parcel[0].attributes.PARCEL)
  await writeJson('normalized_address', normalize(address))
  const { features } = JSON.parse(await readCapture('permits'))
  const seen = new Set()
  for (const { attributes: row } of features) {
    const number = row.AA_ALT_ID?.trim()
    if (!number || seen.has(number) || !Number.isFinite(row.APPR_DATE)) continue
    const name = 'property_improvement_' + seen.size
    seen.add(number)
    const status = row.AA_STATUS?.trim().toUpperCase()
    const statuses = {
      ACTIVE: 'Permitted',
      APPROVED: 'Permitted',
      ISSUED: 'Permitted',
      COMPLETED: 'Completed',
      CANCELLED: 'Cancelled',
      CANCELED: 'Cancelled',
    }
    await writeJson(name, {
      permit_number: number,
      improvement_type: 'SiteDevelopment',
      permit_issue_date: new Date(row.APPR_DATE).toISOString().slice(0, 10),
      improvement_status: statuses[status] ?? null,
      completion_date: null,
      contractor_type: null,
    })
    await writeRelationship({
      type: 'property_improvement_has_address',
      name: 'rel_address_' + name,
      from: name,
      to: 'normalized_address',
    })
    await writeRelationship({
      type: 'parcel_has_property_improvement',
      name: 'rel_parcel_' + name,
      from: 'parcel',
      to: name,
    })
  }
  if (!seen.size) throw Error('No approved development permits with permit numbers')
}
