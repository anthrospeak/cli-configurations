function clean(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
const suffixes =
  'Ave Blvd Bnd Br Cir Ct Cv Dr Fwy Grn Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
    ' ',
  )
function address(line, mail = false) {
  if (!clean(line)) throw Error('No situs available')
  const m =
    /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?: ((?:APT|UNIT|STE|PMB|#) ?[A-Z0-9-]+))?, ([A-Z '-]+) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(line),
    )
  const suffix = suffixes.find((x) => x.toUpperCase() === m?.[4])
  if (
    !m ||
    !suffix ||
    /^0+[A-Z]?$/.test(m[1]) ||
    /^(?:00000|99999)$/.test(m[9]) ||
    [m[3], m[7]].some((x) =>
      /\b(?:UNKNOWN|UNNAMED|NO NAME|NOT AVAILABLE|NOT APPLICABLE|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|UNDETERMINED|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNADDRESSED|PLACEHOLDER|VACANT|N A|NA)\b/.test(
        x,
      ),
    ) ||
    /\b(?:APT|UNIT|STE|PMB|[NS][EW]?|[EW])\b/.test(m[3]) ||
    (!mail && m[8] !== 'TX')
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    ...(!mail && { county_name: 'Montgomery' }),
    state_code: m[8],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[9],
    plus_four_postal_code: m[10] || null,
    route_number: null,
  }
}
function person(first, middle, last, suffix) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  return {
    first_name: title(first),
    middle_name: middle ? title(middle) : null,
    last_name: title(last),
    suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function parties(label) {
  const name = clean(label).replace(/\s+ET AL\.?$/, '')
  if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|ESTATE OF|TRUSTEE|TRUST)\b/.test(name)) return []
  if (/\b(LLC|LTD|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name))
    return [['company', { name, sunbiz_document_number: null }]]
  const found = []
  // The roll normally uses surname, given names. Do not supply an omitted surname.
  for (const part of name.split(/\s*&\s*|, (?=[A-Z'-]+, )/)) {
    const m = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z '-]+?))?(?: (JR|SR|II|III|IV))?$/.exec(part)
    if (!m) continue
    found.push(['person', person(m[2], m[3], m[1], m[4])])
  }
  return found
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 2) throw invalidSourceRecord;
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
  for (const entry of captures) {
    const { name, request } = entry
    if (requests[name]) throw Error('Duplicate capture')
    requests[name] = request
    const ref = 'source_http_request_' + sequence
    await writeJson(ref, request)
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Use --embed-captures')
    await link('source_http_request_has_source_document', ref, doc)
    refs[name] = ref
  }
  const source = (type, key, cap) => link(type + '_has_source_http_request', key, refs[cap])
  async function emit(type, key, record, ...sources) {
    await writeJson(key, record)
    for (const cap of sources) await source(type, key, cap)
  }
  const request = requests.roll
  const id = request?.json?.pid?.value
  if (
    request?.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    typeof id !== 'string' ||
    !/^[1-9]\d*$/.test(id) ||
    Object.keys(request.json).length !== 1 ||
    Object.keys(request.json.pid).length !== 2 ||
    request.json.pid.operator !== '='
  )
    throw invalidSourceRecord;
  const { results: roll, totalProperty } = JSON.parse(await readCapture('roll'))
  if (!Array.isArray(roll) || !roll.length || totalProperty?.propertyCount !== roll.length)
    throw Error('Incomplete property roll')
  if (
    roll.some(
      (x) =>
        String(x.pid) !== id ||
        x.webSuppression !== 0 ||
        x.confidential !== 0 ||
        x.confidentialName ||
        !/^\d{4}$/.test(x.pYear) ||
        x.propType !== 'R' ||
        x.primarySitus !== 1 ||
        x.inactive !== 0 ||
        x.active !== 'Yes',
    )
  )
    throw invalidSourceRecord;
  const year = Math.max(...roll.map((x) => Number(x.pYear)))
  const owners = roll.filter((x) => Number(x.pYear) === year)
  const current = owners[0]
  // Use only MCAD's property address. Require the formatted and component fields
  // to describe the same primary situs, including on all historical roll rows.
  function situsOf(x) {
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix]
      .map(clean)
      .filter(Boolean)
      .join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const locality = [x.city, x.state, x.zip].map(clean)
    // Some streets have no suffix ("301 SHERMAN"). The roll says so in its own field, so parse with
    // a stand-in and report none. A suffix word left inside the name stays ambiguous.
    const bare = !clean(x.streetSuffix)
    if (bare && suffixes.some((s) => clean(x.streetName).split(' ').pop() === s.toUpperCase()))
      throw invalidSourceRecord;
    const situs = address(
      [bare ? street + ' ST' : street, clean(x.streetSecondary)].filter(Boolean).join(' ') +
        ', ' +
        locality.join(' '),
    )
    if (bare) situs.street_suffix_type = null
    if (
      !clean(x.streetName) ||
      /^(?:PMB|P[.]?O[.]? BOX)\b/.test(clean(x.streetSecondary)) ||
      clean(x.streetPrimary) !== street ||
      clean(x.fullSitus) !== [line, ...locality].join(', ') ||
      clean(x.streetNum) !== situs.street_number ||
      clean(x.streetName) !== situs.street_name ||
      clean(x.streetPrefix) !== clean(situs.street_pre_directional_text) ||
      clean(x.streetSuffix) !== clean(situs.street_suffix_type) ||
      situs.street_post_directional_text ||
      clean(x.streetSecondary) !== clean(situs.unit_identifier) ||
      x.condoUnit ||
      x.mhSpaceNum ||
      clean(x.city) !== situs.city_name ||
      clean(x.state) !== situs.state_code ||
      clean(x.zip) !== [situs.postal_code, situs.plus_four_postal_code].filter(Boolean).join('-') ||
      (x.country && !['US', 'USA', 'UNITED STATES'].includes(clean(x.country))) ||
      x.international
    )
      throw invalidSourceRecord;
    return situs
  }
  const situs = situsOf(current)
  // Older rolls abbreviate the same plat ("BK 4 LT 25" for "BLOCK 4, Lot 25"). A mobile home's
  // serial and label describe the home, which can be replaced, not the land.
  const plat = (x) =>
    clean(x.legalDescription)
      .replace(/^S\d+ - /, '')
      .replace(/,? *\b(?:SERIAL|LABEL)\b.*$/, '')
      .replace(/\bBLOCK\b/g, 'BK')
      .replace(/\bLOT\b/g, 'LT')
      .replace(/[, ]+/g, ' ')
      .trim()
  // An earlier roll can predate the address (new lots): entirely blank is missing, not conflicting.
  // It can also name another city for the same number, street, unit and ZIP after a boundary change.
  // Any other difference is still an error, and only the current roll's address is published.
  const unaddressed = (x) =>
    ['fullSitus', 'streetPrimary', 'streetNum', 'streetPrefix', 'streetName', 'streetSuffix', 'streetSecondary', 'city', 'zip'].every(
      (k) => !clean(x[k]),
    )
  const sameSitus = (x) => {
    const earlier = Number(x.pYear) < year
    if (earlier && unaddressed(x)) return true
    const other = situsOf(x)
    if (earlier) other.city_name = situs.city_name
    return JSON.stringify(other) === JSON.stringify(situs)
  }
  for (const x of roll) {
    if (
      // Newer lots have no geographic ID on any roll; every row's property ID was checked above.
      clean(x.geoID) !== clean(current.geoID) ||
      (x.simpleGeo && x.simpleGeo !== clean(x.geoID).replace(/-/g, '')) ||
      // The tax office refers to newer lots by the property ID instead of the geographic ID.
      (x.taxOfficeRef && ![x.geoID, id].includes(String(x.taxOfficeRef))) ||
      plat(x) !== plat(current) ||
      ['lot', 'block', 'tract', 'additionalLegal'].some((k) => clean(x[k]) !== clean(current[k])) ||
      !sameSitus(x)
    )
      throw invalidSourceRecord;
  }
  if (
    owners.some((x) =>
      ['latitude', 'longitude', 'zoning'].some((k) => clean(x[k]) !== clean(current[k])),
    )
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: current.legalDescription || null,
  }
  if (clean(current.zoning)) property.zoning = clean(current.zoning)
  const subdivision = current.legalDescription?.match(/^(?:S\d+ - )?([^,]+),\s*(?:BLOCK|LOT)\b/i)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property, 'roll')
  await emit('normalized_address', 'normalized_address', situs, 'roll')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'roll')
  await link('property_has_parcel', 'property', 'parcel')
  const location = {
    lot: current.lot || null,
    block: current.block || null,
    range: null,
    township: null,
    section: null,
  }
  if (
    Number(current.latitude) > 0 &&
    Number(current.latitude) <= 90 &&
    Number(current.longitude) < 0 &&
    Number(current.longitude) >= -180
  ) {
    location.latitude = Number(current.latitude)
    location.longitude = Number(current.longitude)
  }
  await emit('location', 'location', location, 'roll')
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  const identities = new Map()
  async function partyKey(type, data, cap) {
    const key = JSON.stringify(data)
    if (!identities.has(key)) {
      const ref = type + '_' + (identities.size + 1)
      await writeJson(ref, data)
      identities.set(key, { ref, sources: new Set() })
    }
    const { ref, sources } = identities.get(key)
    if (!sources.has(cap)) {
      await source(type, ref, cap)
      sources.add(cap)
    }
    return ref
  }
  for (const [i, x] of owners.entries()) {
    let mailing
    if (x.addrState === 'TX' && x.addrDeliveryLine && x.addrCity && x.addrZip) {
      try {
        mailing = address(
          [x.addrDeliveryLine, x.addrUnitDesignator].filter(Boolean).join(' ') +
            ', ' +
            x.addrCity +
            ' ' +
            x.addrState +
            ' ' +
            x.addrZip,
          true,
        )
      } catch {
        /* Leave ambiguous mailing lines unmapped. */
      }
    }
    const people = parties(x.name)
    // Only the current roll carries a present ownership relationship.
    if (mailing && people.length)
      await emit('normalized_address', 'normalized_address_mail_' + i, mailing, 'roll')
    for (const [type, data] of people) {
      const key = await partyKey(type, data, 'roll')
      await link(type + '_has_property', key, 'property')
      if (mailing) await link(type + '_has_mailing_address', key, 'normalized_address_mail_' + i)
    }
  }
  // The roll can repeat parcel values once per owner. Never add them together.
  const assessments = new Map()
  const readiness = new Map()
  for (const x of roll) {
    if (
      ![0, 1].includes(x.valueReady) ||
      (readiness.has(x.pYear) && readiness.get(x.pYear) !== x.valueReady)
    )
      throw Error('Inconsistent publication status')
    readiness.set(x.pYear, x.valueReady)
    if (!x.valueReady) continue
    const year = Number(x.pYear)
    const tax = {
      tax_year: year,
      property_land_amount: x.landValue,
      property_building_amount: x.improvementValue,
      property_assessed_value_amount: x.appraisedValue,
      property_market_value_amount: x.marketValue,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (![x.landValue, x.improvementValue, x.appraisedValue, x.marketValue].every(Number.isFinite))
      throw Error('Incomplete roll values')
    if (assessments.has(year) && JSON.stringify(assessments.get(year)) !== JSON.stringify(tax))
      throw invalidSourceRecord;
    assessments.set(year, tax)
  }
  if (!assessments.size) throw Error('No published assessments')
  for (const [year, tax] of assessments) {
    const key = 'tax_' + year
    await emit('tax', key, tax, 'roll')
    await link('property_has_tax', 'property', key)
  }
  if (
    requests.deeds.method !== 'GET' ||
    requests.deeds.multiValueQueryString ||
    requests.deeds.url !==
      'https://prod-container.trueprodigyapi.com/public/property/' + id + '/deeds'
  )
    throw invalidSourceRecord;
  const deeds = JSON.parse(await readCapture('deeds')).results
  if (!Array.isArray(deeds)) throw Error('Missing deed results')
  const days = new Map()
  const seen = new Set()
  for (const row of deeds) {
    const key = String(row.deedID)
    if (!/^\d+$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw invalidSourceRecord;
    seen.add(key)
    const day = row.deedDt?.split(' ')[0]
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
      throw invalidSourceRecord;
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if (owners.some((x) => x.deedDt && x.deedDt.split(' ')[0] !== dates[0]))
    throw Error('Latest deed conflicts with property roll')
  for (const [index, day] of dates.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'deeds')
    await link('property_has_sales_history', 'property', sale)
    const linked = new Set()
    for (const row of days.get(day)) {
      const deed = {}
      const kind = {
        WD: 'Warranty Deed',
        GWD: 'Warranty Deed',
        WDV: 'Warranty Deed',
        SWD: 'Special Warranty Deed',
        STD: "Trustee's Deed",
        CSD: 'Correction Deed',
        QCD: 'Quitclaim Deed',
      }[row.deedType]
      if (kind) deed.deed_type = kind
      for (const [src, field] of [
        ['instrumentNum', 'instrument_number'],
        ['book', 'book'],
        ['page', 'page'],
        ['volume', 'volume'],
      ]) {
        if (row[src]) deed[field] = String(row[src])
      }
      // With no reference and no supported type there is no deed fact to publish; the transfer date
      // and parties of the row still are.
      if (Object.keys(deed).length) {
        const deedKey = 'deed_' + row.deedID
        await emit('deed', deedKey, deed, 'deeds')
        await link('sales_history_has_deed', sale, deedKey)
      }
      for (const label of [row.buyer, row.seller]) {
        for (const [type, data] of parties(label)) {
          const key = await partyKey(type, data, 'deeds')
          if (!linked.has(key)) await link('sales_history_has_' + type, sale, key)
          linked.add(key)
        }
      }
    }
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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
