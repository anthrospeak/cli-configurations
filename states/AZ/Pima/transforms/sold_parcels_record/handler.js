// The jurisdiction is a municipal boundary overlay, not a postal city. Never copy
// an unincorporated county label or the owner's mailing ZIP into the situs.
function municipality(value) {
  const name = value?.trim().toUpperCase()
  return ['TUCSON', 'SOUTH TUCSON', 'MARANA', 'ORO VALLEY', 'SAHUARITA'].includes(name)
    ? name
    : null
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return data.features
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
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
  if (!sales.length) throw noPublishedTransfer;
  const id = sales[0].PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id) || records.some((f) => f.attributes.PARCEL !== id))
    throw invalidSourceRecord;
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.where
  if (
    recordsCaptured?.length !== 1 ||
    capture.name !== 'sales' ||
    capture.request?.url !==
      'https://services3.arcgis.com/9coHY2fvuFjG9HQX/arcgis/rest/services/Sold_Parcels/FeatureServer/0/query' ||
    capture.request.method !== 'GET' ||
    capture.request.multiValueQueryString?.outFields?.length !== 1 ||
    capture.request.multiValueQueryString.outFields[0] !== '*' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== "PARCEL='" + id + "'"
  )
    throw invalidSourceRecord;
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw invalidSourceRecord;
  // Use the parcel centroid from this affidavit layer for the location.
  const point = records.find((f) => f.attributes === sales[0]).centroid
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y))
    throw Error('Missing parcel centroid')
  const address = normalize(sales[0].ADDRESS)
  // CITY includes unincorporated jurisdiction labels. ZIP can be an out-of-state party ZIP.
  const towns = new Set(sales.map((row) => municipality(row.CITY)))
  const seen = new Set()
  for (const row of sales) {
    if (JSON.stringify(normalize(row.ADDRESS)) !== JSON.stringify(address))
      throw invalidSourceRecord;
    const stamp = new Date(row.RecordingDate).toISOString().slice(0, 10)
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.SaleDate) ||
      row.SaleDate > stamp.slice(0, 7) ||
      seen.has(row.OBJECTID)
    )
      throw invalidSourceRecord;
    seen.add(row.OBJECTID)
  }

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  const requestName = 'source_http_request_' + capture.name
  await writeJson(requestName, capture.request)
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', requestName, doc)
  const cite = (kind, name = kind) => link(kind + '_has_source_http_request', name, requestName)
  const residential = sales.every((row) =>
    ['Single Family', '2-4 Plex', 'Condominium', 'Townhouse'].includes(row.PropertyType),
  )
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    // The service describes sold parcels. Property use is distinct from the parcel class.
    property_type: 'LandParcel',
    ...(residential ? { property_usage_type: 'Residential' } : {}),
  })
  if (towns.size === 1 && municipality(sales[0].CITY))
    address.municipality_name = municipality(sales[0].CITY)
  await writeJson('normalized_address', address)
  await writeJson('location', {
    latitude: point.y,
    longitude: point.x,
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
      '%27&outFields=%2A&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  })
  for (const key of ['address', 'location', 'file']) {
    await writeRelationship({
      type: 'property_has_' + key,
      name: 'rel_property_' + key,
      from: 'property',
      to: key === 'address' ? 'normalized_address' : key,
    })
  }
  for (const name of ['property', 'normalized_address', 'location', 'file']) await cite(name)
  for (const [index, row] of sales.entries()) {
    const name = 'sales_history_' + index
    // SaleDate only identifies the month. Recording can be in a later month.
    await writeJson(name, {
      ownership_transfer_date: null,
      purchase_price_amount: row.SalePrice,
    })
    await cite('sales_history', name)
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

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
