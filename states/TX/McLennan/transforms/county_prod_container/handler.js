const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (value) => text(value).toUpperCase()

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder =
  /^(?:NOT ON FILE|ADDRESS PENDING|NO PHYSICAL ADDRESS|NOT AVAILABLE|UNLOCATED|MULTIPLE|TBC|T\.B\.D\.)$|\b(?:TEST|PLACEHOLDER|NOT KNOWN|NOT LISTED|NO SITE|ADDRESS PENDING|UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St',
  ROAD: 'Rd',
  LANE: 'Ln',
  DRIVE: 'Dr',
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  COVE: 'Cv',
  CROSSING: 'Xing',
  HIGHWAY: 'Hwy',
  FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE|HOUSE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix =
      suffixes[last] ||
      (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(
        last,
      )
        ? last[0] + last.slice(1).toLowerCase()
        : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (
    /^(?:ST|STREET|ROAD|RD|DR|BLVD|LN|AVE|CT|HWY|PKWY|WAY|LOOP|PL|TRAIL|CIR|TER)$/.test(street) ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
    /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
    /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b/.test(street) ||
    (!/^(?:CO|COUNTY) RD \d+[A-Z]?$/.test(street) &&
      /\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street)) ||
    placeholder.test(street) ||
    (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)?.[1] || null,
  }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts =
    /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) +#?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      tail,
    )
  if (
    !street ||
    !city ||
    !zip ||
    !/^76\d{3}$/.test(zip[1]) ||
    !parts ||
    /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) ||
    (parts[1] &&
      !direction.test(parts[1]) &&
      / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) ||
    upper(a.situs_state) !== 'TX' ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    placeholder.test(city) ||
    (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  if (suites.some((m) => m[1] !== address.unit_identifier)) throw invalidSourceRecord;
  if (
    /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) ||
    address.unit_identifier ||
    /\bUNIT +#?[A-Z0-9]/.test(legal)
  ) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some((m) => m[1] !== address.unit_identifier))
      throw invalidSourceRecord;
  }
  return {
    ...address,
    country_code: 'US',
    state_code: 'TX',
    county_name: 'McLennan',
    city_name: city || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

function situsOf(x) {
  const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const line = [street, upper(x.streetSecondary)].filter(Boolean).join(' ')
  const formatted = [line, x.city, x.state, x.zip].map(upper).filter(Boolean).join(', ')
  if (
    upper(x.streetPrimary) !== street ||
    upper(x.fullSitus) !== formatted ||
    (x.country && !['US', 'USA', 'UNITED STATES'].includes(upper(x.country))) ||
    x.international ||
    (x.streetSecondary && !/^(?:#|(?:APT|UNIT|STE|SUITE) +#?) *[A-Z0-9-]+$/.test(upper(x.streetSecondary)))
  )
    throw invalidSourceRecord;
  const result = situs({
    situs_num: x.streetNum,
    situs_street_prefx: x.streetPrefix,
    situs_street: x.streetName,
    situs_street_sufix: [x.streetSuffix, x.streetSecondary].map(upper).filter(Boolean).join(' '),
    situs_city: x.city,
    situs_state: x.state,
    situs_zip: x.zip,
    legal_desc: x.legalDescription,
    legal_desc2: x.additionalLegal,
  })
  if ([x.mhSpaceNum, x.condoUnit].some((v) => upper(v) && upper(v) !== result.unit_identifier))
    throw Error('Conflicting property unit')
  return result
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
  const name = upper(label).replace(/\s+(?:ET ?AL|ET ?UX|LTE)\.?$/, '')
  if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|ESTATE OF|TRUSTEE|TRUST|EST)\b/.test(name)) return []
  if (
    (/\b(LLC|LTD|L P|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name) || /^BANK OF [A-Z ]+$/.test(name)) &&
    !/[&]|\bAND\b/.test(name)
  )
    return [['company', { name, sunbiz_document_number: null }]]
  // McLennan CAD files by surname first. A second given name alone does not establish a surname.
  const first = name.split(/\s*&\s*|\s+AND\b/)[0]
  if (
    /\b(?:HOMES?|ISD|BANK|BUILDERS|GROUP|PROPERTIES|HOLDINGS|COMPANY|CO|LLC|INC|INVESTMENTS|REALTY|PARTNERS|ASSOCIATION|SCHOOL|CHURCH|DISTRICT|CITY OF|ESTATE)\b/.test(
      first,
    )
  )
    return []
  const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?(?: (JR|SR|II|III|IV))?$/.exec(first)
  if (!m) return []
  const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
  return [['person', person(m[2], suffix === m[3] ? null : m[3], m[1], suffix)]]
}

function mailingOf(x) {
  const line = [x.addrDeliveryLine, x.addrUnitDesignator].map(upper).filter(Boolean).join(' ')
  const m = /^([1-9]\d*[A-Z]?) (.+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(upper(x.addrZip))
  if (
    !m ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(upper(x.addrCity)) ||
    placeholder.test(upper(x.addrCity)) ||
    upper(x.addrState) !== 'TX'
  )
    return
  try {
    return {
      ...streetParts(m[1], '', m[2]),
      city_name: upper(x.addrCity),
      state_code: 'TX',
      postal_code: zip[1],
      plus_four_postal_code: zip[2] || null,
      country_code: 'US',
    }
  } catch {
    return // Unparsed mailing lines cannot supply any property facts.
  }
}

function verifyRoll(roll, id) {
  const year = Math.max(...roll.map((x) => Number(x.pYear)))
  if (!Number.isInteger(year) || year < 1900 || year > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  const owners = roll.filter((x) => Number(x.pYear) === year)
  const current = owners[0]
  const situs = situsOf(current)
  for (const row of roll) {
    if (
      String(row.pid) !== id ||
      !/^\d{4}$/.test(row.pYear) ||
      row.active !== 'Yes' ||
      row.propType !== 'R' ||
      row.inactive !== 0 ||
      !/^\d{15}$/.test(row.geoID) ||
      row.geoID !== current.geoID ||
      (row.taxOfficeRef && row.taxOfficeRef !== row.geoID) ||
      (row.simpleGeo && row.simpleGeo !== row.geoID) ||
      ['lot', 'block', 'tract', 'asCode'].some((k) => upper(row[k]) !== upper(current[k]))
    )
      throw invalidSourceRecord;
    // Early rolls can omit the entire situs. Only allow a completely empty older address.
    if (
      Number(row.pYear) < year &&
      row.primarySitus == null &&
      [
        'streetNum',
        'streetPrefix',
        'streetName',
        'streetSuffix',
        'streetPrimary',
        'fullSitus',
        'streetSecondary',
        'city',
        'state',
        'zip',
        'condoUnit',
        'mhSpaceNum',
        'country',
        'international',
      ].every((k) => !text(row[k]))
    )
      continue
    if (row.primarySitus !== 1 || JSON.stringify(situsOf(row)) !== JSON.stringify(situs))
      throw invalidSourceRecord;
  }
  if (
    owners.some((row) =>
      [
        'legalDescription',
        'additionalLegal',
        'latitude',
        'longitude',
        'zoning',
        'useCd',
        'legalAcreage',
      ].some((k) => upper(row[k]) !== upper(current[k])),
    )
  )
    throw invalidSourceRecord;
  if (
    !(
      Number(current.latitude) > 31.1 &&
      Number(current.latitude) < 31.96 &&
      Number(current.longitude) > -97.78 &&
      Number(current.longitude) < -96.75
    )
  )
    throw invalidSourceRecord;
  return { owners, current, situs }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (![1, 2].includes(captures.length)) throw invalidSourceRecord;
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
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
    input.captures.sourceUrl !== request.url ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(id) ||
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
        x.inactive !== 0 ||
        x.active !== 'Yes',
    )
  )
    throw invalidSourceRecord;
  const { owners, current, situs } = verifyRoll(roll, id)
  const legal = upper(current.legalDescription)
  const printedLot = /\bLOT (.+?)(?: BLOCK | ACRES? |$)/.exec(legal)?.[1]
  const printedBlock = /\bBL(?:OC)?K ([A-Z0-9-]+)/.exec(legal)?.[1]
  if (
    (current.lot && printedLot && upper(current.lot) !== printedLot) ||
    (current.block && printedBlock && upper(current.block) !== printedBlock)
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      [current.legalDescription, current.additionalLegal].filter(Boolean).join(' ') || null,
  }
  // Texas appraisal category A covers single-family residential property.
  // It does not establish attachment style or a particular structure.
  if (current.useCd === 'A1') property.property_usage_type = 'Residential'
  if (upper(current.zoning)) property.zoning = upper(current.zoning)
  const subdivision = current.legalDescription?.match(/^(.+?) (?:BLOCK|BLK|LOT)\b/i)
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
    section: /\bSEC(?:TION)? ([A-Z0-9-]+)/.exec(legal)?.[1] || null,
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
  if (location.latitude != null) {
    await emit(
      'geometry',
      'geometry',
      { latitude: location.latitude, longitude: location.longitude },
      'roll',
    )
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (Number(current.legalAcreage) > 0 && Number.isFinite(Number(current.legalAcreage))) {
    const acres = Number(current.legalAcreage)
    await emit(
      'lot',
      'lot',
      {
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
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
      },
      'roll',
    )
    await link('property_has_lot', 'property', 'lot')
  }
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
    const mailing = mailingOf(x)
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
    if (
      !x.valueReady ||
      [x.landValue, x.improvementValue, x.appraisedValue, x.marketValue].every((v) => v === 'N/A')
    )
      continue
    const year = Number(x.pYear)
    const tax = {
      tax_year: year,
      property_land_amount: x.landValue,
      property_building_amount: x.improvementValue,
      property_market_value_amount: x.marketValue,
      property_assessed_value_amount: x.appraisedValue,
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
  for (const [year, tax] of assessments) {
    const key = 'tax_' + year
    await emit('tax', key, tax, 'roll')
    await link('property_has_tax', 'property', key)
  }
  if (!requests.deeds && roll.every((x) => !x.deedDt) && captures.length === 1) return
  if (
    requests.deeds.method !== 'GET' ||
    requests.deeds.multiValueQueryString ||
    requests.deeds.url !== 'https://prod-container.trueprodigyapi.com/public/property/' + id + '/deeds'
  )
    throw invalidSourceRecord;
  const deeds = JSON.parse(await readCapture('deeds')).results
  if (!Array.isArray(deeds)) throw Error('Missing deed results')
  if (deeds.length) {
    await emit(
      'file',
      'file_deeds',
      { name: 'McLennan CAD deed history ' + id, original_url: requests.deeds.url },
      'deeds',
    )
    await link('property_has_file', 'property', 'file_deeds')
  }
  const days = new Map()
  const seen = new Set()
  for (const row of deeds) {
    const key = String(row.deedID)
    if (!/^[1-9]\d*$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw invalidSourceRecord;
    seen.add(key)
    // A plat or affidavit date is not a transfer date. Legacy OT entries
    // can be empty duplicates. Require a named buyer and a real reference.
    if (['CONV', 'PLAT', 'AFF'].includes(row.deedType)) continue
    if (row.deedType === 'OT' && upper(row.deedDescription) === '"NOT IN USE" OT') {
      if (!upper(row.buyer) || ![row.volume, row.instrumentNum].some((v) => /[1-9]/.test(text(v)))) continue
    } else if (
      !/\bDEEDS?\b/.test(upper(row.deedDescription)) ||
      /TRUST DEED|DEED OF TRUST|MORTGAGE|RELEASE|EASEMENT/.test(upper(row.deedDescription))
    )
      throw invalidSourceRecord;
    const day = row.deedDt?.split(' ')[0]
    if (
      day > new Date().toISOString().slice(0, 10) ||
      day < '1800-01-01' ||
      ['1900-01-01', '1899-12-30', '1899-12-31'].includes(day) ||
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw invalidSourceRecord;
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()]
    .filter((day) =>
      days
        .get(day)
        .some(
          (row) =>
            !/CORRECTION/.test(upper(row.deedDescription)) &&
            (!upper(row.buyer) || upper(row.buyer) !== upper(row.seller)),
        ),
    )
    .sort()
    .reverse()
  if (
    (dates.length && !owners.some((x) => x.deedDt)) ||
    owners.some((x) => x.deedDt && x.deedDt.split(' ')[0] !== dates[0])
  )
    throw Error('Latest deed conflicts with property roll')
  for (const [index, day] of dates.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'deeds')
    await link('property_has_sales_history', 'property', sale)
    const linked = new Set()
    const instruments = new Map()
    for (const row of days.get(day)) {
      const deed = {}
      const kind = {
        GD: 'Gift Deed',
        DL: 'Warranty Deed',
        WD: 'Warranty Deed',
        GWD: 'Warranty Deed',
        CWD: 'Warranty Deed',
        WDVL: 'Warranty Deed',
        GWDVL: 'Warranty Deed',
        SWDVL: 'Special Warranty Deed',
        CORR: 'Correction Deed',
        ED: 'Personal Representative Deed',
        SHER: "Sheriff's Deed",
        SWD: 'Special Warranty Deed',
        STD: "Trustee's Deed",
        CSD: 'Correction Deed',
        QCD: 'Quitclaim Deed',
      }[row.deedType]
      if (row.deedType === 'WD' && row.deedDescription && upper(row.deedDescription) !== 'WARRANTY DEED')
        throw invalidSourceRecord;
      if (kind) deed.deed_type = kind
      for (const [src, field] of [
        ['instrumentNum', 'instrument_number'],
        ['book', 'book'],
        ['page', 'page'],
        ['volume', 'volume'],
      ]) {
        if (text(row[src]) && !/^0+$/.test(text(row[src]))) deed[field] = text(row[src])
      }
      if (!deed.instrument_number && !deed.book && !deed.volume && !deed.page && !kind)
        throw invalidSourceRecord;
      // The index can repeat the same recorded instrument for another party.
      const ref =
        deed.instrument_number || (deed.volume && deed.page) ? JSON.stringify(deed) : String(row.deedID)
      if (!instruments.has(ref)) {
        const deedKey = 'deed_' + row.deedID
        await emit('deed', deedKey, deed, 'deeds')
        await link('deed_has_file', deedKey, 'file_deeds')
        await link('sales_history_has_deed', sale, deedKey)
        instruments.set(ref, deedKey)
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
