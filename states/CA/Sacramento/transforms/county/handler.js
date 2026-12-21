function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  if (!clean(line)) return { reason: 'MISSING_SITUS_ADDRESS' }
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) return { reason: 'CONFLICTING_UNIT' }
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if (!town || !/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town) || !zip || !/^9[56]/.test(zip[1]) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    return { reason: 'INVALID_SITUS_ADDRESS' }
  const tokens = street.split(' ')
  const number = tokens.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const expanded = { STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', BOULEVARD: 'Blvd', DRIVE: 'Dr', PLACE: 'Pl',
    COURT: 'Ct', LANE: 'Ln', CIRCLE: 'Cir', HIGHWAY: 'Hwy', PARKWAY: 'Pkwy', TERRACE: 'Ter', TRAIL: 'Trl' }
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = expanded[tokens.at(-1)] ?? suffixes.find(s => s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || /\b(?:ST|AVE|RD|BLVD|WAY|DR|CT|LN) \d/.test(name))
    return { reason: 'AMBIGUOUS_STREET_NAME' }
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town, county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip[1], plus_four_postal_code: zip[2] ?? null,
  }
}

function situs(parcel, expectedId) {
  if (typeof parcel?.APN !== 'string' || !/^\d{14}$/.test(parcel.APN) || /^0+$/.test(parcel.APN) ||
      parcel.APN !== expectedId || (parcel.APN_DASH &&
      (typeof parcel.APN_DASH !== 'string' || parcel.APN_DASH.replace(/-/g, '') !== parcel.APN)))
    return { reason: 'PARCEL_IDENTIFIER_MISMATCH' }
  const site = address(parcel.SitusAddress1, parcel.City, parcel.SitusZip, parcel.Unit)
  if (site.reason) return site
  if (clean(parcel.FullAddress)) {
    const full = address(parcel.FullAddress, parcel.City, parcel.SitusZip, parcel.Unit)
    if (full.reason) return full
    if (Object.keys(site).some(key => full[key] !== site[key])) return { reason: 'CONFLICTING_SITUS_ADDRESS' }
  }
  const locality = clean(parcel.SitusAddress2)?.toUpperCase()
  const cityZip = /^([A-Z '-]+),?\s+CA\s+(\d{5})(?:-?(\d{4}))?$/.exec(locality)
  if (locality && (!cityZip || cityZip[1].trim() !== site.city_name || cityZip[2] !== site.postal_code ||
      (cityZip[3] && site.plus_four_postal_code && cityZip[3] !== site.plus_four_postal_code)))
    return { reason: 'CONFLICTING_LOCALITY' }
  return site
}

function transferDate(parcel) {
  const description = String(parcel.DocumentTypeDescription ?? '').toUpperCase().trim()
  const types = description.split(/\s*\/\s*/)
  if (!types.every(type => /^(?:GRANT|CORP\.?|CORPORATION|JNT TEN|JOINT TENANCY|QUIT ?CLAIM|TRUSTEE'?S?|GIFT|TAX) DEED$/.test(type))) return null
  const date = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.exec(parcel.DocumentDate)?.[1]
  if (!date || !Number.isFinite(Date.parse(parcel.DocumentDate)) || new Date(date).toISOString().slice(0, 10) !== date ||
      (/^\d{8}$/.test(parcel.DocumentBook) && parcel.DocumentBook !== date.replace(/-/g, ''))) return null
  return date
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const captures = input?.captures?.captures
  const requestFor = name => captures.find(c => c.name === name)?.request
  if (!Array.isArray(captures) || captures.length !== 2 ||
      !['parcel', 'assessment'].every(name => requestFor(name)?.method === 'GET' && input.capture_documents?.[name]))
    throw Error('Expected embedded Sacramento parcel and assessment captures with GET requests')
  const base = 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/'
  const expectedId = requestFor('parcel').url?.slice((base + 'public/').length)
  if (!/^\d{14}$/.test(expectedId) || requestFor('parcel').url !== base + 'public/' + expectedId ||
      requestFor('assessment').url !== base + expectedId + '/assessmentvaluescurrentyear')
    throw Error('Unexpected Sacramento capture request')
  async function source(name, entities) {
    const key = 'source_http_request_' + name
    await writeJson(key, requestFor(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
  const parcel = JSON.parse(await readCapture('parcel'))
  const id = parcel?.APN
  const site = situs(parcel, expectedId)
  if (site.reason) return reject(site.reason)
  if (parcel.GISType !== 'Parcels') return reject('INVALID_PARCEL_TYPE')
  const location = { block: clean(parcel.Block), lot: clean(parcel.Lot), township: null, range: null, section: null }
  const center = parcel.Geometry?.centroid
  if (Number.isFinite(center?.X) && Number.isFinite(center.Y) && Math.abs(center.X) <= 180 && Math.abs(center.Y) <= 90) {
    location.latitude = center.Y
    location.longitude = center.X
  }
  if (!location.block && !location.lot && location.latitude == null) return reject('MISSING_PARCEL_LOCATION')
  await writeJson('property', {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: clean(parcel.LongLegalDescription),
    subdivision: clean(parcel.SubdivisionName),
  })
  await writeJson('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')

  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  const propertyEntities = ['property', 'normalized_address', 'location']
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  propertyEntities.push('parcel')

  if (Number.isFinite(parcel.LotSize) && parcel.LotSize >= 1) {
    await writeJson('lot', {
      lot_area_sqft: Math.round(parcel.LotSize), lot_size_acre: parcel.LotSize / 43560,
      lot_type: parcel.LotSize > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
    propertyEntities.push('lot')
  }
  // A single polygon cannot represent holes or disjoint parcel components.
  const rings = parcel.Geometry?.polygons?.flatMap(p => p.rings) ?? []
  const points = rings[0]?.coordinates ?? []
  if (rings.length === 1 && points.length >= 3 && points.every(p =>
      Number.isFinite(p.X) && Number.isFinite(p.Y) && Math.abs(p.X) <= 180 && Math.abs(p.Y) <= 90)) {
    await writeJson('geometry', { polygon: points.map(p => ({ latitude: p.Y, longitude: p.X })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
    propertyEntities.push('geometry')
  }
  // The assessor describes the most recent transfer, separately from the
  // recorder's trust deed. A slash-delimited family is not an exact subtype.
  const description = clean(parcel.DocumentTypeDescription)?.toUpperCase()
  const date = transferDate(parcel)
  if (date) {
    await writeJson('sales_history', { ownership_transfer_date: date })
    await link('property_has_sales_history', 'property', 'sales_history')
    propertyEntities.push('sales_history')
    const types = {
      'GRANT DEED': 'Grant Deed', 'QUITCLAIM DEED': 'Quitclaim Deed', 'QUIT CLAIM DEED': 'Quitclaim Deed',
      "TRUSTEE'S DEED": "Trustee's Deed", 'TRUSTEES DEED': "Trustee's Deed", 'TRUSTEE DEED': "Trustee's Deed",
      'GIFT DEED': 'Gift Deed', 'TAX DEED': 'Tax Deed',
    }
    const book = clean(parcel.DocumentBook)
    const page = clean(parcel.DocumentPage)
    const deed = {}
    if (book) deed.book = book
    if (page) deed.page = page
    if (types[description]) deed.deed_type = types[description]
    if (Object.keys(deed).length) {
      await writeJson('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      propertyEntities.push('deed')
    }
  }

  // This parcel snapshot identifies a roll and district, but has no bill.
  const jurisdiction = clean(parcel.TaxJurisdiction)
  if (jurisdiction && /^(?:19|20)\d{2}$/.test(parcel.LastRollYear) && parcel.TaxRollStatus === 'ACTIVE') {
    await writeJson('tax', {
      tax_year: Number(parcel.LastRollYear), property_building_amount: null,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    })
    await writeJson('tax_jurisdiction', { jurisdiction_name: jurisdiction })
    await link('property_has_tax', 'property', 'tax')
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
    propertyEntities.push('tax', 'tax_jurisdiction')
  }
  await source('parcel', propertyEntities)
}
