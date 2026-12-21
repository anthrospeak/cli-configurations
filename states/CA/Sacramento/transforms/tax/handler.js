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

export async function handler({ input, readCapture, writeJson, writeRelationship, skip, reject }) {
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
  const roll = JSON.parse(await readCapture('assessment'))
  const url = requestFor('assessment').url
  if (roll === null) {
    if (parcel.TaxRollStatus === 'INACTIVE' && parcel.LastRollYear == null)
      return skip('NO_CURRENT_ASSESSMENT')
    return reject('MISSING_CURRENT_ASSESSMENT')
  }
  if (roll.ParcelNumber !== id) return reject('ASSESSMENT_PARCEL_MISMATCH')
  if (!/^(?:19|20)\d{2}$/.test(roll.RollYear) ||
      (parcel.LastRollYear != null && String(roll.RollYear) !== String(parcel.LastRollYear)))
    return reject('ASSESSMENT_YEAR_MISMATCH')
  if (!Number.isFinite(roll.Total)) return reject('INVALID_ASSESSMENT_TOTAL')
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
  const tax = {
    tax_year: Number(roll.RollYear),
    property_building_amount: Number.isFinite(roll.Structure) ? roll.Structure : null,
    property_land_amount: Number.isFinite(roll.Land) ? roll.Land : null,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  }
  const components = [roll.Land, roll.Structure, roll.Fixtures, roll.PersonalProperty]
  if (components.every(Number.isFinite)) {
    tax.property_assessed_value_amount = components.reduce((a, b) => a + b, 0)
  }
  if ([roll.HomeOwnerExemption, roll.OtherExemption].every(Number.isFinite)) {
    tax.property_exemption_amount = roll.HomeOwnerExemption + roll.OtherExemption
    if (tax.property_assessed_value_amount - tax.property_exemption_amount === roll.Total) {
      tax.property_taxable_value_amount = roll.Total
    }
  }
  await writeJson('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  await writeJson('file', { original_url: url, name: 'Sacramento County assessment roll ' + roll.RollYear })
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  await source('parcel', propertyEntities)
  const entities = ['tax', 'file']
  if (Number.isFinite(roll.HomeOwnerExemption) && roll.HomeOwnerExemption > 0) {
    await writeJson('tax_exemption', {
      exemption_type: null, exemption_value: roll.HomeOwnerExemption, tax_year: tax.tax_year,
    })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
    entities.push('tax_exemption')
  }
  await source('assessment', entities)
}
