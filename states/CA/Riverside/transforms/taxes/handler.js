function clean(value) {
  return String(value ?? '').trim() || null
}

function parseAddress(line, city, postal, unit) {
  if (typeof line !== 'string') return null
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) return null
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if ((town && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))) || (clean(postal) && !zip) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    return null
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
    return null
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town ?? null, county_name: 'Riverside', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject, skip }) {
  const request = input.captures.captures.find((entry) => entry.name === 'assessment')?.request
  if (request?.method !== 'POST' || request.url !== 'https://rivcoview.rivcoacr.org/data/ajaxcalls/db/getData.php' ||
      typeof request.body !== 'string' || !/^qtype=assessment_info&field=mv_Location%3APIN&value=\d{9}$/.test(request.body))
    throw Error('Expected a RivCoView assessment request')
  const rows = JSON.parse(await readCapture('assessment'))
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) return reject('INVALID_ASSESSMENT_CAPTURE')
  const row = rows[0]
  const id = row.Account
  if (typeof id !== 'string' || request.body.slice(-9) !== id)
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  const address = parseAddress(row.address)
  if (!address) return reject('INVALID_SITUS_ADDRESS')
  if (![row.lat, row.lng].every(value => typeof value === 'number' || typeof value === 'string'))
    return reject('INVALID_COORDINATES')
  const lat = Number(row.lat)
  const lon = Number(row.lng)
  if (!clean(row.lat) || !clean(row.lng) || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
    return reject('INVALID_COORDINATES')

  const amount = (value) => {
    const raw = String(value ?? '')
      .replace(/[$,]/g, '')
      .trim()
    return /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null
  }

  // The tax summary may lag the annual roll by several years.
  const billedYear = row.tax?.[0]?.[0] === 'Tax Year' ? Number(row.tax[1]?.[0]) : null
  const bills = new Map()
  const history = row.history ?? []
  if (!Array.isArray(history)) return reject('INVALID_ASSESSMENT_HISTORY')
  for (const entry of history) {
    if (typeof entry?.RollCaste !== 'string') return reject('INVALID_ASSESSMENT_HISTORY')
    if (entry.RollCaste !== 'Annual') continue
    if (!/^\d{4}$/.test(entry.TaxYear)) return reject('INVALID_TAX_YEAR')
    const year = Number(entry.TaxYear)
    if (bills.has(year)) return reject('AMBIGUOUS_ANNUAL_ASSESSMENT')
    const bill = {
      property_building_amount: amount(entry.AssessedStructure),
      property_land_amount: amount(entry.AssessedLand),
    }
    const assessed = amount(entry.AssessedTot)
    const taxable = amount(entry.NetTaxable)
    if (assessed !== null) bill.property_assessed_value_amount = assessed
    if (taxable !== null) bill.property_taxable_value_amount = taxable
    if (Object.values(bill).some((v) => v !== null)) bills.set(year, bill)
  }
  const total = amount(row.taxTotal)
  if (Number.isInteger(billedYear) && billedYear >= 1000 && billedYear <= 9999 && total !== null) {
    const bill = bills.get(billedYear) ?? { property_building_amount: null }
    bill.yearly_tax_amount = total
    bills.set(billedYear, bill)
  }
  if (!bills.size) {
    if (row.history == null || history.some((entry) => entry.RollCaste === 'Annual') ||
        (row.tax != null && (!Array.isArray(row.tax) || row.tax.length)) || clean(row.taxTotal))
      return reject('INVALID_TAX_DATA')
    return skip('NO_ANNUAL_ASSESSMENT')
  }

  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  await writeJson('source_http_request', request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents['assessment'],
    )
  }

  const legal = row.LegalDescription?.trim() || null
  // Restrict extraction to an unambiguous single-lot tract description.
  const plat =
    /^(?:[.\d]+ ACRES (?:M\/L )?IN )?LOT (\d+) MB \d+\/\d+ TR (\d+(?:-\d+)?)(?: & INT IN COMMON AREAS)?$/i.exec(
      legal,
    )
  const buildings = Array.isArray(row.imprv) ? row.imprv : []
  // A separately assessed residential garage is not a second dwelling.
  const candidates = buildings.filter(
    (b) =>
      !Array.isArray(b.details) ||
      !b.details.some(
        (item) => item.label === 'Building Type' && item.value === 'Residential Garage',
      ),
  )
  const building = candidates.length === 1 ? candidates[0] : null
  const detail = (label) => {
    if (!Array.isArray(building?.details)) return null
    const matches = building.details.filter((item) => item.label === label)
    return matches.length === 1 ? matches[0].value : null
  }
  const built = detail('Year Built')
  const type = detail('Building Type')
  const manufactured = /Manufactured Home/i.test(type)
  const dwelling = manufactured || /Single Family Residence/i.test(type)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (plat) property.subdivision = 'TR ' + plat[2]
  if (dwelling) {
    property.property_type = manufactured ? 'ManufacturedHome' : 'SingleFamily'
    property.property_usage_type = 'Residential'
    if (/Double-Wide Manufactured Home/i.test(type))
      property.structure_form = 'ManufacturedHousingMultiWide'
    if (/^[1-9]\d{3}$/.test(built)) {
      property.property_structure_built_year = Number(built)
      property.build_status = 'Improved'
    }
  }
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')

  await writeJson('normalized_address', address)
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request',
  )
  await link('property_has_address', 'property', 'normalized_address')
  await writeJson('location', {
    latitude: lat,
    longitude: lon,
    township: null,
    range: null,
    section: null,
    block: null,
    ...(plat ? { lot: plat[1] } : {}),
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', 'source_http_request')

  await writeJson('file', {
    name: 'RivCoView property report ' + id,
    original_url: 'https://rivcoview.rivcoacr.org/#/Property-Search/' + id,
  })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  for (const [year, bill] of bills) {
    const name = 'tax_' + year
    await writeJson(name, {
      tax_year: year,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      ...bill,
    })
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    await link('tax_has_source_http_request', name, 'source_http_request')
  }

  // Bill columns mix levies and charges. Use only identifiable taxing bodies,
  // never a line-item code as an authority identifier or a charge as a tax base.
  const authorities = new Map()
  const city = /^\d{3}-\d{3}\s+([A-Z ']+)$/i.exec(row.District?.trim())?.[1]
  for (const label of row.tax?.[0]?.slice(1) ?? []) {
    const caption = /^\d{2}-\d{4}\s+(.+?)\s+\(\$[\d,.]+\)$/.exec(label)?.[1]
    if (!caption) continue
    const school = /^(.+ UNIFIED(?: SCHOOL)?)(?: B&I)?$/.exec(caption)
    const district = /^(CFD \d{2,4}-\d+)(?:\s|$)/.exec(caption)
    if (school) authorities.set(school[1], 'School District')
    else if (/ JR COLLEGE$/.test(caption)) authorities.set(caption, 'Community College District')
    else if (district) authorities.set(district[1], 'Special District')
    else if (
      city &&
      (caption.startsWith('CITY OF ' + city + ' ') || caption.startsWith('CITY OF ' + city + '-'))
    )
      authorities.set('CITY OF ' + city, 'Municipal')
  }

  if (bills.has(billedYear)) {
    let count = 0
    for (const [authority_name, authority_category] of authorities) {
      const name = 'tax_authority_' + ++count
      await writeJson(name, {
        authority_name,
        authority_category,
        authority_account_identifier: null,
      })
      await link('tax_authority_has_source_http_request', name, 'source_http_request')
      // The schema permits just one direct authority. Link the first named
      // body on the bill and preserve every other one with its source.
      if (count === 1) {
        await link('property_has_tax_authority', 'property', name)
        await link('tax_has_authority', 'tax_' + billedYear, name)
      }
    }
  }
}
