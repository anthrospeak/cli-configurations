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
  if (row.ADR_STATUS?.trim() !== 'ONE') return null
  const address = normalize(row.ADDRESS_OL)
  if (!address) return null
  const town = municipality(row.JURIS_OL)
  if (town) address.municipality_name = town
  return address
}

function location(row, legal) {
  const trs = /^(\d\d)(\d\d)(\d\d)([EW])$/.exec(row.TRS_OL)
  const subdivision = plat(legal)
  const lot = row.LOT_R?.trim() || row.LOT?.trim().replace(/^0+(?=\d)/, '') || null
  if (lot && subdivision && lot !== subdivision[2]) return { reason: 'CONFLICTING_LOTS' }
  if (!Number.isFinite(row.LAT) || !Number.isFinite(row.LON)) return { reason: 'MISSING_PARCEL_CENTROID' }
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
    return null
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
    return null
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

// The Assessor's ownership record contains a deed sequence or legacy docket/page.
// RECORDDATE is the recording date, not the date the parcel geometry changed.
function transfer(row) {
  const raw = row.RECORDDATE?.trim()
  if (!raw) return null
  if (!/^(?:18|19|20)\d{6}$/.test(raw)) return { reason: 'INVALID_DEED_DATE' }
  const day = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6)
  const date = new Date(day)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day)
    return { reason: 'INVALID_DEED_DATE' }
  const docket = row.DOCKET?.trim()
  const sequence = row.SEQ_NUM_D
  if (sequence != null && typeof sequence !== 'string' && !Number.isSafeInteger(sequence))
    return { reason: 'INVALID_DEED_SEQUENCE' }
  if (/^\d{11}$/.test(String(sequence))) {
    // Legacy sequences do not consistently encode a calendar day of year.
    if (!String(sequence).startsWith(raw.slice(0, 4)))
      return { reason: 'DEED_YEAR_MISMATCH' }
    return { day, deed: { instrument_number: String(sequence) } }
  }
  if (/^[1-9]\d*$/.test(docket) && Number.isSafeInteger(row.PAGE) && row.PAGE > 0)
    return { day, deed: { book: docket, page: String(row.PAGE) } }
  return null
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const raw = await readCapture('parcel')
  let data
  try {
    data = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_PARCEL_JSON')
    throw error
  }
  const records = data?.features
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(records) || records.length !== 1)
    return reject('INCOMPLETE_PARCEL_RESULTS')
  const row = records[0]?.attributes
  const id = row?.PARCEL
  if (typeof id !== 'string' || !/^\d{8}[A-Z0-9]$/.test(id)) return reject('INVALID_PARCEL_ID')
  const captures = input.captures?.captures
  const capture = captures?.[0]
  const query = capture?.request?.multiValueQueryString
  const matches = (key, value) =>
    Array.isArray(query?.[key]) && query[key].length === 1 && query[key][0] === value
  if (
    captures?.length !== 1 ||
    capture?.name !== 'parcel' ||
    capture.request?.url !==
      'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer/12/query' ||
    capture.request.method !== 'GET' ||
    !matches('outFields', '*') ||
    !matches('returnGeometry', 'true') ||
    !matches('outSR', '4326') ||
    !matches('f', 'json') ||
    !matches('where', "PARCEL='" + id + "'")
  )
    return reject('PARCEL_CAPTURE_MISMATCH')
  const selector = input.captures?.request_identifier
  if (selector && (typeof selector !== 'string' || selector.replace(/-/g, '').toUpperCase() !== id))
    return reject('PARCEL_ID_MISMATCH')

  const textFields = [
    'LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4', 'CURZONE_OL', 'ADR_STATUS', 'ADDRESS_OL',
    'JURIS_OL', 'LOT_R', 'LOT', 'RECORDDATE', 'DOCKET',
  ]
  if (textFields.some((key) => row[key] != null && typeof row[key] !== 'string'))
    return reject('INVALID_PARCEL_FIELDS')
  const address = parcelAddress(row)
  if (!address) return reject('MISSING_OR_AMBIGUOUS_SITUS')
  const details = property(row)
  const site = location(row, details.property_legal_description_text)
  if (site.reason) return reject(site.reason)
  const recorded = transfer(row)
  if (recorded?.reason) return reject(recorded.reason)
  // ArcGIS may return holes or several disjoint rings. The schema permits a single polygon.
  const rings = records[0].geometry?.rings
  if (rings != null && !Array.isArray(rings)) return reject('INVALID_PARCEL_BOUNDARY')
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (pt) =>
          !Array.isArray(pt) ||
          !Number.isFinite(pt[0]) ||
          !Number.isFinite(pt[1]) ||
          Math.abs(pt[0]) > 180 ||
          Math.abs(pt[1]) > 90,
      ) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      return reject('INVALID_PARCEL_BOUNDARY')
  }

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  const requestName = 'source_http_request_' + capture.name
  await writeJson(requestName, capture.request)
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', requestName, doc)
  const cite = (kind, name = kind) => link(kind + '_has_source_http_request', name, requestName)
  await writeJson('property', details)
  await cite('property')
  async function attach(name, value) {
    await writeJson(name, value)
    await cite(name)
    await writeRelationship({
      type: 'property_has_' + name,
      name: 'rel_property_' + name,
      from: 'property',
      to: name,
    })
  }
  await writeJson('normalized_address', address)
  await writeRelationship({
    type: 'property_has_address',
    name: 'rel_property_address',
    from: 'property',
    to: 'normalized_address',
  })
  await attach('parcel', { parcel_identifier: id })
  await cite('normalized_address')
  await attach('location', site)
  if (rings?.length === 1) {
    const ring = rings[0]
    await writeJson('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
    await cite('geometry')
  }
  if (recorded) {
    await attach('sales_history', { ownership_transfer_date: recorded.day })
    await writeJson('deed', recorded.deed)
    await link('sales_history_has_deed', 'sales_history', 'deed')
    await cite('deed')
  }
  // Use the assessor measurement where it supplies a length-independent area.
  // A site count (S) does not measure area. GIS area is approximate.
  const measured = Number.isFinite(row.LANDMEAS) && row.LANDMEAS > 0
  const sqft =
    measured && row.LANDUNIT === 'F'
      ? row.LANDMEAS
      : measured && row.LANDUNIT === 'A'
        ? row.LANDMEAS * 43560
        : row.GISAREA > 0
          ? row.GISAREA
          : row.GISACRES * 43560
  if (Number.isFinite(sqft) && sqft > 0) {
    const acres =
      measured && ['F', 'A'].includes(row.LANDUNIT)
        ? sqft / 43560
        : row.GISACRES > 0
          ? row.GISACRES
          : sqft / 43560
    await attach('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(sqft) || null,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
