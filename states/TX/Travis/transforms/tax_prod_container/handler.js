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
  if (unit && /^(?:0+|UNKNOWN|NONE|NULL|NA|TBD|-+)$/i.test(unit)) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (
    captures
      .map((c) => c.name)
      .sort()
      .join() !== ['roll'].join()
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const line = [site.streetNum, site.streetPrefix, site.streetName, site.streetSuffix]
    .filter(Boolean)
    .join(' ')
  const unit = clean(site.streetSecondary).match(/^(?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/)?.[1]
  if ((site.streetSecondary && !unit) || (site.condoUnit && clean(site.condoUnit) !== unit))
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  // Some TCAD situs records have no city. Keep it null even when the mailing city is populated.
  const situs = address(site.streetPrimary, site.city, site.zip, 'Travis', unit)
  await writeJson('normalized_address', situs)
  await evidence('roll', 'normalized_address')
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
  await writeJson('file', {
    name: 'TCAD annual appraisal values',
    original_url: 'https://travis.prodigycad.com/property-detail/' + id,
  })
  await link('property_has_file', 'property', 'file')
  await evidence('roll', 'file')

  // Appraised and market values are distinct from tax levies or payments.
  for (const row of years) {
    const key = 'tax_' + row.pYear
    if (
      !/^\d{4}$/.test(row.pYear) ||
      ![row.landValue, row.improvementValue, row.marketValue, row.appraisedValue].every(Number.isFinite)
    )
      throw invalidSourceRecord;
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
    await link('tax_has_file', key, 'file')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["deeds"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
