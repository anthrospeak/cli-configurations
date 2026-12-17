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

function date(value) {
  return Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : null
}

function permitType(row) {
  const work = [row.TYPE, row.WORKCLASS].join(' ')
  if (/solar/i.test(work)) return 'Solar'
  if (/fenc/i.test(work)) return 'Fencing'
  if (/pool|spa\b/i.test(work)) return 'PoolSpaInstallation'
  if (/demolition/i.test(work)) return 'Demolition'
  if (/electrical/i.test(work)) return 'Electrical'
  if (/plumbing/i.test(work)) return 'Plumbing'
  if (/mechanical|hvac/i.test(work)) return 'MechanicalHVAC'
  if (/addition/i.test(work)) return 'BuildingAddition'
  return 'ResidentialConstruction'
}

export async function handler({ readCapture, writeJson, writeRelationship }) {
  const { features } = JSON.parse(await readCapture('permits'))
  const id = features[0]?.attributes.PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id) || features.some((f) => f.attributes.PARCEL !== id)) {
    throw Error('Permit parcel mismatch')
  }
  const address = await primaryAddress(readCapture, id)
  await writeJson('normalized_address', normalize(address))
  await writeJson('parcel', { parcel_identifier: id })
  const seen = new Set()
  for (const { attributes: row } of features) {
    const number = row.NUMBER?.trim()
    if (!number || !date(row.ISSUEDATE) || seen.has(number)) continue
    const name = 'property_improvement_' + seen.size
    seen.add(number)
    const statuses = {
      issued: 'Permitted',
      inspections: 'InProgress',
      complete: 'Completed',
      completed: 'Completed',
      canceled: 'Cancelled',
      cancelled: 'Cancelled',
      'on hold': 'OnHold',
    }
    await writeJson(name, {
      permit_number: number,
      improvement_type: permitType(row),
      improvement_action: /new dwelling/i.test(row.WORKCLASS) ? 'New' : null,
      application_received_date: date(row.APPLYDATE),
      permit_issue_date: date(row.ISSUEDATE),
      improvement_status: statuses[row.STATUS?.trim().toLowerCase()] ?? null,
      completion_date: date(row.COMPLETEDATE),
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
  if (!seen.size) throw Error('No issued permits')
}
