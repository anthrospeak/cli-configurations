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
    PK: 'Pkwy',
    BV: 'Blvd',
    LOOP: 'Loop',
    SQ: 'Sq',
    CV: 'Cv',
    PT: 'Pt',
    PS: 'Pass',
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
  if (row.ADDRESS != null) checkStreet(row, row.ADDRESS)
  normalize(row)
  return row
}

function date(value) {
  return Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : null
}

function permitType(row) {
  const work = [row.TYPE, row.WORKCLASS].join(' ')
  if (/solar/i.test(work)) return 'Solar'
  if (/fenc/i.test(work)) return 'Fencing'
  if (/\b(?:pool|spa)\b/i.test(work)) return 'PoolSpaInstallation'
  if (/demolition/i.test(work)) return 'Demolition'
  if (/electrical/i.test(work)) return 'Electrical'
  if (/plumbing/i.test(work)) return 'Plumbing'
  if (/mechanical|hvac/i.test(work)) return 'MechanicalHVAC'
  if (/addition/i.test(work)) return 'BuildingAddition'
  return /new dwelling/i.test(work) ? 'ResidentialConstruction' : null
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('permits'))
  const permits = features(data)
  const row = permits[0].attributes
  const number = row.NUMBER?.trim()
  if (
    permits.length !== 1 ||
    !number ||
    input.captures.request_identifier !== number ||
    !Number.isSafeInteger(row.ISSUEDATE) ||
    row.ISSUEDATE <= 0
  )
    throw Error('Expected one matching dated permit')
  const address = await primaryAddress(readCapture, row.PARCEL)
  checkStreet(address, row.ADDRESS, row.UNITORSUITE)
  if (
    (row.APPLYDATE != null &&
      (!Number.isSafeInteger(row.APPLYDATE) ||
        row.APPLYDATE <= 0 ||
        row.APPLYDATE > row.ISSUEDATE)) ||
    (row.COMPLETEDATE != null &&
      (!Number.isSafeInteger(row.COMPLETEDATE) || row.COMPLETEDATE < row.ISSUEDATE))
  )
    throw Error('Inconsistent permit dates')
  const statuses = {
    issued: 'Permitted',
    complete: 'Completed',
    completed: 'Completed',
    canceled: 'Cancelled',
    cancelled: 'Cancelled',
    'on hold': 'OnHold',
  }
  const improvement = {
    permit_number: number,
    improvement_type: permitType(row),
    improvement_action: /new dwelling/i.test(row.WORKCLASS) ? 'New' : null,
    application_received_date: date(row.APPLYDATE),
    permit_issue_date: date(row.ISSUEDATE),
    improvement_status: statuses[row.STATUS?.trim().toLowerCase()] ?? null,
    completion_date: date(row.COMPLETEDATE),
    contractor_type: null,
  }
  await writeJson('normalized_address', normalize(address))
  await writeJson('parcel', { parcel_identifier: address.PARCEL })
  await writeJson('property_improvement', improvement)
  await writeRelationship({
    type: 'property_improvement_has_address',
    name: 'rel_improvement_address',
    from: 'property_improvement',
    to: 'normalized_address',
  })
  await writeRelationship({
    type: 'parcel_has_property_improvement',
    name: 'rel_parcel_improvement',
    from: 'parcel',
    to: 'property_improvement',
  })
}
