const api = 'https://prod-container.trueprodigyapi.com/public/property/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const street = (value) =>
  clean(value).replace(
    /\b(DRIVE|LANE|STREET|ROAD|COURT|AVENUE|BOULEVARD|TRAIL)$/,
    (word) =>
      ({
        DRIVE: 'DR',
        LANE: 'LN',
        STREET: 'ST',
        ROAD: 'RD',
        COURT: 'CT',
        AVENUE: 'AVE',
        BOULEVARD: 'BLVD',
        TRAIL: 'TRL',
      })[word]
  )

function address(line, city, zip, county, unit = null) {
  if (unit && /^(?:0+|UNKNOWN|NONE|NULL|NA|TBD|-+)$/i.test(unit)) throw Error('Unresolved unit')
  const words = street(line).split(' ')
  const number = words.shift()
  const suffix = 'Dr St Ln Blvd Pl Way Trl Ave Ct Ter Loop Cir Rd Pkwy Cv Path Hwy Pass Run Sq Bnd Xing'
    .split(' ')
    .find((x) => x.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !words.length ||
    !/[A-Z]/.test(words.join(' ')) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|NONE|TBD|UNADDRESSED|NO SITUS|N\/?A|NULL|NO ADDRESS|NOT AVAILABLE|UNAVAILABLE|UNNAMED|UNDETERMINED)\b/.test(
      clean(line + ' ' + (city ?? ''))
    ) ||
    (city != null && !/^[A-Z][A-Z '-]*$/.test(clean(city))) ||
    !/^(?!00000|99999)\d{5}(-\d{4})?$/.test(zip) ||
    /#|\b(?:APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|SPACE|PO BOX)\b/i.test(line)
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit,
    city_name: clean(city) || null,
    state_code: 'TX',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: county } : {}),
  }
}

function person(raw, surnameFirst) {
  const parts = clean(raw).split(' ')
  if (
    parts.length < 2 ||
    parts.length > 4 ||
    parts.some((x) => !/^[A-Z]+$/.test(x)) ||
    /\b(?:INC|LLC|TRUST|BANK|LTD|COMPANY|MORTGAGE|CORP|UNKNOWN|CONFIDENTIAL|ET AL|JR|SR|III|II|LP|AND)\b/.test(
      clean(raw)
    )
  )
    return null
  const title = (x) => x[0] + x.slice(1).toLowerCase()
  const last = surnameFirst ? parts.shift() : parts.pop()
  return {
    first_name: title(parts.shift()),
    last_name: title(last),
    middle_name: parts.map(title).join(' ') || null,
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (
    captures
      .map((c) => c.name)
      .sort()
      .join() !== ['deeds', 'roll'].join()
  )
    throw Error('Unexpected TCAD captures')
  const request = (key) => captures.find((x) => x.name === key)?.request
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const sources = new Set()
  async function evidence(key, type, entity = type) {
    const ref = 'source_http_request_' + key.replace(/-/g, '_')
    if (!sources.has(key)) {
      await writeJson(ref, request(key))
      await link('source_http_request_has_source_document', ref, input.capture_documents[key])
      sources.add(key)
    }
    await link(type + '_has_source_http_request', entity, ref)
  }
  const query = request('roll')
  const id = query?.json?.pid?.value
  const roll = JSON.parse(await readCapture('roll'))
  if (
    query?.url !== api + 'search' ||
    query.method !== 'POST' ||
    Object.keys(query.json ?? {}).join() !== 'pid' ||
    query.json?.pid?.operator !== '=' ||
    typeof id !== 'string' ||
    !/^[1-9]\d*$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    !Array.isArray(roll.results) ||
    roll.results.length !== Number(roll.totalProperty.propertyCount) ||
    roll.results.some((x) => String(x.pid) !== id || x.webSuppression || x.confidential)
  )
    throw Error('TCAD record does not match parcel')
  const years = roll.results
    .filter((x) => x.valueReady === 1 && x.active === 'Yes')
    .sort((a, b) => b.pYear - a.pYear)
  const site = years[0]
  if (
    !site ||
    !site.streetPrimary ||
    site.primarySitus !== 1 ||
    site.state !== 'TX' ||
    !site.geoID ||
    new Set(years.map((x) => x.pYear)).size !== years.length ||
    roll.results.some(
      (x) =>
        x.geoID !== site.geoID ||
        x.streetPrimary !== site.streetPrimary ||
        x.propType !== 'R' ||
        x.fullSitus !== site.fullSitus ||
        x.primarySitus !== 1 ||
        x.state !== 'TX' ||
        x.mhSpaceNum ||
        x.streetNum !== site.streetNum ||
        x.streetName !== site.streetName ||
        x.streetPrefix !== site.streetPrefix ||
        x.streetSuffix !== site.streetSuffix ||
        x.streetSecondary !== site.streetSecondary ||
        x.condoUnit !== site.condoUnit ||
        x.zip !== site.zip ||
        x.city !== site.city
    )
  )
    throw Error('Conflicting TCAD history or unsupported unit')
  const line = [site.streetNum, site.streetPrefix, site.streetName, site.streetSuffix]
    .filter(Boolean)
    .join(' ')
  const unit = clean(site.streetSecondary).match(/^(?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/)?.[1]
  if ((site.streetSecondary && !unit) || (site.condoUnit && clean(site.condoUnit) !== unit))
    throw Error('Unresolved TCAD unit')
  const full = [
    [site.streetPrimary, site.streetSecondary].filter(Boolean).join(' '),
    site.city,
    site.state,
    site.zip,
  ]
    .filter(Boolean)
    .join(', ')
  if (
    !site.streetName ||
    street(line) !== street(site.streetPrimary) ||
    (site.fullSitus && clean(site.fullSitus) !== clean(full))
  )
    throw Error('Conflicting TCAD address components')
  // Some TCAD situs records have no city. Keep it null even when the mailing city is populated.
  const situs = address(site.streetPrimary, site.city, site.zip, 'Travis', unit)
  await writeJson('normalized_address', situs)
  await evidence('roll', 'normalized_address')
  await writeJson('parcel', { parcel_identifier: id })
  await evidence('roll', 'parcel')
  const property = {
    parcel_identifier: id,
    property_type: unit ? 'Unit' : 'LandParcel',
    property_legal_description_text: site.legalDescription || null,
    zoning: site.zoning || null,
    subdivision:
      site.legalDescription?.match(/^LOT \S+ (?:BLK \S+ )?(?:OLT \S+ DIV \S+ )?(.+)$/)?.[1] ?? null,
  }
  await writeJson('property', property)
  await evidence('roll', 'property')
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    block: site.block || null,
    lot: site.lot || null,
    township: null,
    range: null,
    section: null,
  }
  if (site.latitude && site.longitude) {
    location.latitude = Number(site.latitude)
    location.longitude = Number(site.longitude)
  }
  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  await evidence('roll', 'location')
  await link('property_has_parcel', 'property', 'parcel')
  if (Number(site.legalAcreage) > 0) {
    await writeJson('lot', {
      lot_size_acre: Number(site.legalAcreage),
      lot_area_sqft: Math.round(Number(site.legalAcreage) * 43560),
      driveway_condition: null,
      driveway_material: null,
      fence_height: null,
      fence_length: null,
      fencing_type: null,
      landscaping_features: null,
      lot_condition_issues: null,
      lot_length_feet: null,
      lot_type: null,
      lot_width_feet: null,
      view: null,
    })
    await link('property_has_lot', 'property', 'lot')
    await evidence('roll', 'lot')
  }

  // Appraised and market values are distinct from tax levies or payments.
  for (const row of years) {
    const key = 'tax_' + row.pYear
    if (
      !/^\d{4}$/.test(row.pYear) ||
      ![row.landValue, row.improvementValue, row.marketValue, row.appraisedValue].every(Number.isFinite)
    )
      throw Error('Invalid TCAD valuation')
    await writeJson(key, {
      tax_year: Number(row.pYear),
      property_land_amount: row.landValue,
      property_building_amount: row.improvementValue,
      property_market_value_amount: row.marketValue,
      property_assessed_value_amount: row.appraisedValue,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', key)
    await evidence('roll', 'tax', key)
  }

  if (request('deeds')?.url !== api + id + '/deeds' || request('deeds').method !== 'GET')
    throw Error('TCAD deed parcel mismatch')
  const deeds = JSON.parse(await readCapture('deeds')).results
  if (
    !Array.isArray(deeds) ||
    !deeds.length ||
    deeds.some((d) => !d.deedID || (d.pid != null && String(d.pid) !== id)) ||
    new Set(deeds.map((d) => String(d.deedID))).size !== deeds.length ||
    (site.deedDt && !deeds.some((d) => d.deedDt === site.deedDt))
  )
    throw Error('Missing or conflicting TCAD deed history')
  const parties = new Map()
  async function party(raw, surnameFirst = true) {
    const name = clean(raw).replace(/\s*&$/, '')
    const company = /\b(?:LLC|INC|CORP|LTD|LP|MORTGAGE|CORPORATION)$/.test(name)
    const value = company ? { name, sunbiz_document_number: null } : person(name, surnameFirst)
    if (!value) return null
    const signature = JSON.stringify(value)
    if (!parties.has(signature)) {
      const type = company ? 'company' : 'person'
      const key = type + '_' + parties.size
      await writeJson(key, value)
      parties.set(signature, { key, type })
    }
    return parties.get(signature)
  }
  const owners = [await party(site.name), await party(site.nameSecondary, false)].filter(Boolean)
  const mail =
    site.addrState === 'TX' &&
    !site.addrUnitDesignator &&
    /^\d+ /.test(site.addrDeliveryLine) &&
    site.addrCity &&
    site.addrZip &&
    owners.length
  if (mail) {
    await writeJson('normalized_address_mail', address(site.addrDeliveryLine, site.addrCity, site.addrZip))
    await evidence('roll', 'normalized_address', 'normalized_address_mail')
  }
  for (const owner of owners) {
    await link(owner.type + '_has_property', owner.key, 'property')
    await evidence('roll', owner.type, owner.key)
    if (mail) await link(owner.type + '_has_mailing_address', owner.key, 'normalized_address_mail')
  }
  const cited = new Set()
  const types = {
    'WARRANTY DEED': 'Warranty Deed',
    'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    'SUBSTITUTE TRUSTEE DEED': "Trustee's Deed",
    'TRUSTEE DEED': "Trustee's Deed",
    'QUITCLAIM DEED': 'Quitclaim Deed',
    'GIFT DEED': 'Gift Deed',
  }
  // Listing, divorce and miscellaneous entries alone do not establish a conveyance.
  const transfers = deeds
    .filter((d) => types[clean(d.deedDescription)] && d.deedDt)
    .sort((a, b) => b.deedDt.localeCompare(a.deedDt))
  if (!transfers.length) throw Error('No dated TCAD conveyances')
  for (const [index, d] of transfers.entries()) {
    const key = 'sales_history_' + index
    const date = d.deedDt.slice(0, 10)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw Error('Invalid TCAD deed date')
    await writeJson(key, { ownership_transfer_date: date })
    await evidence('deeds', 'sales_history', key)
    await link('property_has_sales_history', 'property', key)
    const ref = d.instrumentNum || [d.volume, d.book, d.page].filter(Boolean).join('/') || d.deedID
    const file = 'file_' + index
    await writeJson(file, {
      original_url: request('deeds').url,
      name: 'TCAD ' + types[clean(d.deedDescription)] + ' ' + ref + ' ' + date,
    })
    await link('property_has_file', 'property', file)
    await evidence('deeds', 'file', file)
    const deed = 'deed_' + index
    const record = { deed_type: types[clean(d.deedDescription)] }
    if (d.instrumentNum) record.instrument_number = d.instrumentNum
    for (const field of ['volume', 'book', 'page'])
      if (d[field] && !/^0+$/.test(d[field])) record[field] = d[field]
    await writeJson(deed, record)
    await link('sales_history_has_deed', key, deed)
    await link('deed_has_file', deed, file)
    await evidence('deeds', 'deed', deed)
    const participants = new Set()
    const actors = []
    for (const raw of [d.buyer, d.seller]) {
      const [primary, other] = clean(raw).split(' & ')
      actors.push(await party(primary))
      // Secondary names can omit their surname. Keep only complete
      // given, middle and family names in this unstructured field.
      if (other?.split(' ').length === 3) actors.push(await party(other, false))
    }
    for (const actor of actors) {
      if (!actor || participants.has(actor.key)) continue
      participants.add(actor.key)
      await link('sales_history_has_' + actor.type, key, actor.key)
      if (!cited.has(actor.key)) await evidence('deeds', actor.type, actor.key)
      cited.add(actor.key)
    }
  }
}
