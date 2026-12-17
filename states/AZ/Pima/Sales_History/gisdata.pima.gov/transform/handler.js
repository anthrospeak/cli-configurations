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

// The Assessor's ownership record contains a deed sequence or legacy docket/page.
// RECORDDATE is the recording date, not the date the parcel geometry changed.
function transfer(row) {
  const raw = row.RECORDDATE?.trim()
  if (!/^(?:18|19|20)\d{6}$/.test(raw)) throw Error('Missing deed date')
  const day = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6)
  const date = new Date(day)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day)
    throw Error('Invalid deed date')
  const docket = row.DOCKET?.trim()
  if (/^\d{11}$/.test(String(row.SEQ_NUM_D))) {
    // Legacy sequences do not consistently encode a calendar day of year.
    if (!String(row.SEQ_NUM_D).startsWith(raw.slice(0, 4)))
      throw Error('Deed sequence and recording year disagree')
    return { day, reference: 'sequence ' + row.SEQ_NUM_D }
  }
  if (/^[1-9]\d*$/.test(docket) && Number.isInteger(row.PAGE) && row.PAGE > 0)
    return { day, reference: 'docket ' + docket + ', page ' + row.PAGE }
  throw Error('Missing Pima deed reference')
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const rows = features(JSON.parse(await readCapture('ownership')))
  const id = rows[0]?.attributes.PARCEL
  if (rows.length !== 1 || !/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Expected one Pima parcel')
  const { day, reference } = transfer(rows[0].attributes)
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  if (rows[0].attributes.ADDRESS_OL?.trim()) checkStreet(address, rows[0].attributes.ADDRESS_OL)
  const request = input.captures.captures.find((c) => c.name === 'ownership')?.request
  if (!request) throw Error('Missing ownership source request')
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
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
    name: 'Pima County Assessor ownership record, ' + reference,
    original_url:
      'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer/12/query?where=PARCEL%3D%27' +
      id +
      '%27&outFields=PARCEL%2CADDRESS_OL%2CSEQ_NUM_D%2CRECORDDATE%2CDOCKET%2CPAGE&returnGeometry=false&f=json',
  })
  for (const to of ['file', 'location']) {
    await writeRelationship({
      type: 'property_has_' + to,
      name: 'rel_property_' + to,
      from: 'property',
      to,
    })
  }
  // The deed reference documents an ownership recording. No price or sale type is published here.
  await writeJson('sales_history', { ownership_transfer_date: day })
  // Link the transfer to the assessor query containing its recording sequence.
  await writeJson('source_http_request_ownership', request)
  const document = input.capture_documents?.ownership
  if (document) {
    await writeRelationship({
      type: 'source_http_request_has_source_document',
      name: 'rel_ownership_document',
      from: 'source_http_request_ownership',
      to: document,
    })
  }
  await writeRelationship({
    type: 'sales_history_has_source_http_request',
    name: 'rel_transfer_request',
    from: 'sales_history',
    to: 'source_http_request_ownership',
  })
  await writeRelationship({
    type: 'property_has_address',
    name: 'rel_address',
    from: 'property',
    to: 'normalized_address',
  })
  await writeRelationship({
    type: 'property_has_sales_history',
    name: 'rel_transfer',
    from: 'property',
    to: 'sales_history',
  })
  await writeRelationship({
    type: 'sales_history_has_file',
    name: 'rel_transfer_file',
    from: 'sales_history',
    to: 'file',
  })
}
