// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim(),
  )
}

function property(row) {
  const legal = [row.LEGAL1, row.LEGAL2, row.LEGAL3, row.LEGAL4, row.LEGAL5]
    .map((line) => line?.trim())
    .filter(Boolean)
    .join(' ')
  const description = legal || row.LEGAL?.trim() || null
  return {
    parcel_identifier: row.PARCEL,
    subdivision: plat(description)?.[1] ?? null,
    property_legal_description_text: description,
    property_type: 'LandParcel',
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const records = features(JSON.parse(await readCapture('parcel')))
  if (records.length !== 1) throw Error('Expected exactly one parcel')
  const row = records[0].attributes
  const id = row.PARCEL
  if (!/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Missing Pima parcel identifier')
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.where
  if (
    recordsCaptured?.length !== 1 ||
    capture.name !== 'parcel' ||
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
  const address = normalize(row.ADDRESS_OL)
  const details = property(row)
  const description = plat(details.property_legal_description_text)
  await writeJson('property', { ...details, zoning: row.CURZONE_OL?.trim() || null })

  async function attach(name, value) {
    await writeJson(name, value)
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
  {
    const trs = /^(\d\d)(\d\d)(\d\d)([EW])$/.exec(row.TRS_OL)
    await attach('location', {
      latitude: row.LAT ?? null,
      longitude: row.LON ?? null,
      lot: row.LOT_R?.trim() || description?.[2] || null,
      township: trs?.[1] ?? null,
      range: trs ? trs[2] + trs[4] : null,
      section: trs?.[3] ?? null,
      block: description?.[3] ?? null,
    })
  }
  if (row.GISACRES > 0) {
    await attach('lot', {
      lot_size_acre: row.GISACRES,
      lot_area_sqft: Math.round(row.GISACRES * 43560) || null,
      lot_type:
        row.GISACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
