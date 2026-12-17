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

// Even-odd containment across disjoint parts and holes. A parcel centroid
// intersection alone cannot support a permit-to-address relationship.
function inside(point, rings) {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) throw Error('Missing site point')
  const { x, y } = point
  let hit = false
  for (const ring of rings) {
    if (ring.length < 4 || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw Error('Open permit ring')
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = ring[i - 1],
        [c, d] = ring[i]
      if (![a, b, c, d].every(Number.isFinite)) throw Error('Invalid polygon')
      if (
        (x - a) * (d - b) === (y - b) * (c - a) &&
        x >= Math.min(a, c) &&
        x <= Math.max(a, c) &&
        y >= Math.min(b, d) &&
        y <= Math.max(b, d)
      )
        throw Error('Site on permit boundary')
      if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) hit = !hit
    }
  }
  return hit
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('permits'))
  const permits = features(data)
  const row = permits[0].attributes
  const number = row.AA_ALT_ID?.trim()
  if (
    permits.length !== 1 ||
    !number ||
    input.captures.request_identifier !== number ||
    !Number.isSafeInteger(row.APPR_DATE) ||
    row.APPR_DATE <= 0
  )
    throw Error('Expected one matching dated permit')
  const sites = JSON.parse(await readCapture('sites'))
  const rings = permits[0].geometry?.rings
  if (
    !rings?.length ||
    data.spatialReference?.wkid !== 4326 ||
    sites.spatialReference?.wkid !== 4326
  )
    throw Error('Missing WGS84 permit or address geometry')
  const points = features(sites).filter((p) => inside(p.geometry, rings))
  if (points.length !== 1) throw Error('No unique site in development permit boundary')
  const address = points[0].attributes
  if (!/^\d{8}[A-Z0-9]$/.test(address.PARCEL) || address.ADR_PRIM !== 'Y')
    throw Error('No primary parcel address in permit')
  checkStreet(address, address.ADDRESS)
  // APPR_DATE is an approval, not an issue or completion date.
  const statuses = {
    ISSUED: 'Permitted',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
    CANCELED: 'Cancelled',
  }
  const improvement = {
    permit_number: number,
    improvement_type: 'SiteDevelopment',
    improvement_status: statuses[row.AA_STATUS?.trim().toUpperCase()] ?? null,
    completion_date: null,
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
