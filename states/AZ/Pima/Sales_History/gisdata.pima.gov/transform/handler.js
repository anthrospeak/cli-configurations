// Parse only the situs printed on this record. No city or ZIP is inferred.
function normalize(raw, separateUnit) {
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

  const clean = (s) =>
    String(s ?? '')
      .toUpperCase()
      .replace(/\./g, '')
      .trim()
      .replace(/\s+/g, ' ')
  const line = clean(raw)
  const unitPattern = /(?:,?\s+)(?:UNIT\s+|APT\s+|STE\s+|SUITE\s+|#\s*)([A-Z0-9-]+)$/
  const printed = unitPattern.exec(line)?.[1]
  const unit = clean(separateUnit).replace(/^(?:UNIT |APT |STE |SUITE |#\s*)/, '')
  if ((unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) || (printed && unit && printed !== unit))
    throw Error('Ambiguous situs unit')
  const words = line.replace(unitPattern, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    words.length > 1 && Object.hasOwn(suffixes, words.at(-1)) ? suffixes[words.pop()] : null
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NONE|TBD|NA|UNASSIGNED|UNNAMED|VACANT|UNIT|APT|STE|SUITE|PO BOX)\b/.test(
      street,
    ) ||
    words.some((word) => dir.test(word)) ||
    (!suffix && words.length === 1 && Object.hasOwn(suffixes, street)) ||
    words.slice(1).some((word) => Object.hasOwn(suffixes, word))
  )
    throw Error('Missing or ambiguous property street')
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: printed || unit || null,
    route_number: null,
    city_name: null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: null,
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
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.where
  if (
    recordsCaptured?.length !== 1 ||
    capture.name !== 'ownership' ||
    capture.request?.url !==
      'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer/12/query' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== "PARCEL='" + id + "'"
  )
    throw Error('Pima capture mismatch')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const record = rows[0].attributes
  const address = normalize(record.ADDRESS_OL)
  if (!Number.isFinite(record.LAT) || !Number.isFinite(record.LON))
    throw Error('Missing parcel coordinates')
  const request = capture.request
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await writeJson('normalized_address', address)
  await writeJson('location', {
    latitude: record.LAT,
    longitude: record.LON,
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
      '%27&outFields=PARCEL%2CADDRESS_OL%2CLAT%2CLON%2CSEQ_NUM_D%2CRECORDDATE%2CDOCKET%2CPAGE&returnGeometry=false&f=json',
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
