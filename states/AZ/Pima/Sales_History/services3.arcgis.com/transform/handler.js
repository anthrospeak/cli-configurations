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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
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
  if (!sales.length) throw Error('No supported full-interest priced affidavit')
  const id = sales[0].PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id) || records.some((f) => f.attributes.PARCEL !== id))
    throw Error('Sale parcel mismatch')
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.where
  if (
    recordsCaptured?.length !== 1 ||
    capture.name !== 'sales' ||
    capture.request?.url !==
      'https://services3.arcgis.com/9coHY2fvuFjG9HQX/arcgis/rest/services/Sold_Parcels/FeatureServer/0/query' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== "PARCEL='" + id + "'"
  )
    throw Error('Pima capture mismatch')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  // Use the parcel centroid from this affidavit layer for the location.
  const point = records.find((f) => f.attributes === sales[0]).centroid
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y))
    throw Error('Missing parcel centroid')
  const address = normalize(sales[0].ADDRESS)
  const seen = new Set()
  for (const row of sales) {
    if (JSON.stringify(normalize(row.ADDRESS)) !== JSON.stringify(address))
      throw Error('Inconsistent affidavit streets or units')
    const stamp = new Date(row.RecordingDate).toISOString().slice(0, 10)
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.SaleDate) ||
      row.SaleDate > stamp.slice(0, 7) ||
      seen.has(row.OBJECTID)
    )
      throw Error('Invalid or duplicate sales affidavit')
    seen.add(row.OBJECTID)
  }
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: sales[0].PropertyType === 'Single Family' ? 'SingleFamily' : 'LandParcel',
  })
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
      '%27&outFields=OBJECTID%2CPARCEL%2CADDRESS%2CSalePrice%2CRecordingDate%2CSaleDate%2CPropertyType%2CDeed%2CZIP%2CPartialInterest%2CPersonalProperty%2CValidationDescription&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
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
    // SaleDate only identifies the month. Recording can be in a later month.
    await writeJson(name, {
      ownership_transfer_date: null,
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
