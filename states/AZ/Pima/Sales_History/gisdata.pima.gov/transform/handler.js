// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim().replace(/\s+SQ\d{11}$/, ''),
  )
}

function property(row) {
  // The published GIS dictionary identifies LEGAL5 as a former tax code.
  const legal = [row.LEGAL1, row.LEGAL2, row.LEGAL3, row.LEGAL4]
    .map((line) => line?.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
  const description = legal || null
  return {
    parcel_identifier: row.PARCEL,
    subdivision: plat(description)?.[1]?.replace(/\s+(?:[NSEW]LY|[NSEW])\s+PTN$/, '') ?? null,
    zoning: row.CURZONE_OL?.trim() || null,
    property_legal_description_text: description,
    // Regional Parcels describes the parcel itself and does not establish a building type.
    property_type: 'LandParcel',
  }
}

// The jurisdiction is a municipal boundary overlay, not a postal city. Never copy
// an unincorporated county label or the owner's mailing ZIP into the situs.
function municipality(value) {
  const name = value?.trim().toUpperCase()
  return ['TUCSON', 'SOUTH TUCSON', 'MARANA', 'ORO VALLEY', 'SAHUARITA'].includes(name)
    ? name
    : null
}

function parcelAddress(row) {
  if (row.ADR_STATUS?.trim() !== 'ONE') throw Error('No unique property street')
  const address = normalize(row.ADDRESS_OL)
  const town = municipality(row.JURIS_OL)
  if (town) address.municipality_name = town
  return address
}

function location(row, legal) {
  const trs = /^(\d\d)(\d\d)(\d\d)([EW])$/.exec(row.TRS_OL)
  const subdivision = plat(legal)
  const lot = row.LOT_R?.trim() || row.LOT?.trim().replace(/^0+(?=\d)/, '') || null
  if (lot && subdivision && lot !== subdivision[2]) throw Error('Conflicting subdivision lots')
  if (!Number.isFinite(row.LAT) || !Number.isFinite(row.LON)) throw Error('Missing parcel centroid')
  return {
    latitude: row.LAT,
    longitude: row.LON,
    lot: lot || subdivision?.[2] || null,
    township: trs?.[1] ?? null,
    range: trs ? trs[2] + trs[4] : null,
    section: trs?.[3] ?? null,
    block: subdivision?.[3] ?? null,
  }
}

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
    capture.request.method !== 'GET' ||
    capture.request.multiValueQueryString?.outFields?.length !== 1 ||
    capture.request.multiValueQueryString.outFields[0] !== '*' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== "PARCEL='" + id + "'"
  )
    throw Error('Pima capture mismatch')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  const requestName = 'source_http_request_' + capture.name
  await writeJson(requestName, capture.request)
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', requestName, doc)
  const cite = (kind, name = kind) => link(kind + '_has_source_http_request', name, requestName)
  const record = rows[0].attributes
  const details = property(record)
  await writeJson('property', details)
  await writeJson('normalized_address', parcelAddress(record))
  await writeJson('location', location(record, details.property_legal_description_text))
  await writeJson('file', {
    name: 'Pima County Assessor ownership record, ' + reference,
    original_url:
      'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer/12/query?where=PARCEL%3D%27' +
      id +
      '%27&outFields=%2A&returnGeometry=false&f=json',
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
  for (const name of ['sales_history', 'property', 'normalized_address', 'location', 'file'])
    await cite(name)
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
