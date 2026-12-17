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

function address(line, city, zip, county) {
  const words = street(line).split(' ')
  const number = words.shift()
  const suffix = 'Dr St Ln Blvd Pl Way Trl Ave Ct Ter Loop Cir Rd Pkwy Cv Path Hwy Pass Run Sq Bnd Xing'
    .split(' ')
    .find((x) => x.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !words.length ||
    !/^[A-Z '-]+$/.test(clean(city)) ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(line)
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: null,
    city_name: clean(city),
    state_code: 'TX',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: county } : {}),
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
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
    query.json?.pid?.operator !== '=' ||
    typeof id !== 'string' ||
    !/^\d+$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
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
    years.some(
      (x) =>
        x.geoID !== site.geoID ||
        x.streetPrimary !== site.streetPrimary ||
        x.streetSecondary ||
        x.condoUnit ||
        x.zip !== site.zip ||
        (x.city && site.city && x.city !== site.city)
    )
  )
    throw Error('Conflicting TCAD history or unsupported unit')
  const permitRows = request('permits') ? JSON.parse(await readCapture('permits')) : []
  if (
    request('permits') &&
    (request('permits').url !== 'https://data.austintexas.gov/resource/3syk-w9eu.json' ||
      request('permits').multiValueQueryString.tcad_id[0] !== site.geoID)
  )
    throw Error('Wrong permit query')
  // Multiple storefronts may share a geographic ID. Both the modern
  // address and the permit location must identify the same street. Older
  // Austin exports right-pad the street before a letter and 00000.
  if (permitRows.some((p) => p.tcad_id !== site.geoID)) throw Error('Austin permit geographic ID mismatch')
  const permits = permitRows.filter((p) => street(p.original_address1) === street(site.streetPrimary))
  const city = site.city || permits[0]?.original_city
  if (
    (permitRows.length && !permits.length) ||
    permits.some(
      (p) =>
        street(p.permit_location?.replace(/\s{5,}[A-Z]\s+00000$/, '')) !== street(site.streetPrimary) ||
        clean(p.original_city) !== clean(city) ||
        p.original_state !== 'TX' ||
        p.original_zip !== site.zip
    )
  )
    throw Error('Austin permit situs conflict')
  const situs = address(site.streetPrimary, city, site.zip, 'Travis')
  await writeJson('normalized_address', situs)
  await evidence('roll', 'normalized_address')
  if (permits.length) await evidence('permits', 'normalized_address')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: site.legalDescription || null,
    zoning: site.zoning || null,
    subdivision: site.legalDescription?.match(/^LOT \S+ (?:BLK \S+ )?(?:OLT \S+ DIV \S+ )?(.+)$/)?.[1] ?? null,
  }
  await writeJson('property', property)
  await evidence('roll', 'property')
  await link('property_has_address', 'property', 'normalized_address')
  const location = { block: site.block || null, lot: site.lot || null, township: null, range: null, section: null }
  if (site.latitude && site.longitude) {
    location.latitude = Number(site.latitude)
    location.longitude = Number(site.longitude)
  }
  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  await evidence('roll', 'location')

  if (request('deeds')?.url !== api + id + '/deeds') throw Error('TCAD deed parcel mismatch')
  const deeds = JSON.parse(await readCapture('deeds')).results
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
    await writeJson(key, { ownership_transfer_date: date })
    await evidence('deeds', 'sales_history', key)
    // This group allows a single direct edge. Keep every dated conveyance
    // connected to the complete deed history, with individual file references on the property.
    if (!index) await link('property_has_sales_history', 'property', key)
    const ref = d.instrumentNum || [d.volume, d.book, d.page].filter(Boolean).join('/') || d.deedID
    const file = 'file_' + index
    await writeJson(file, {
      original_url: request('deeds').url,
      name: 'TCAD ' + types[clean(d.deedDescription)] + ' ' + ref + ' ' + date,
    })
    await link('property_has_file', 'property', file)
    await evidence('deeds', 'file', file)
    if (!index) await link('sales_history_has_file', key, file)
  }
}
