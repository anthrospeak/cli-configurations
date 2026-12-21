const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const validId = v => typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v)

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|PR|PRIVATE ROAD|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|UNLOCATED|NOT PROVIDED|NOT KNOWN|MULTIPLE|VARIOUS|MISSING|N[ .-]?A|T[ .-]?B[ .-]?D|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APARTMENT|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw invalidSourceRecord;
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw invalidSourceRecord;
  return {
    country_code: 'US', county_name: 'Wise', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}

// Check every year and owner independently. Only property columns may supply the situs.
function rollOf({ results, totalProperty }, id) {
  if (!validId(id) || !Array.isArray(results) || !results.length || results.length !== totalProperty?.propertyCount)
    throw invalidSourceRecord;
  const years = new Map()
  let address, current
  for (const x of results) {
    const year = Number(x.pYear)
    if (!Number.isSafeInteger(x.pid) || x.pid <= 0 || x.pid !== results[0].pid ||
        String(x.pid) !== id || !/^[A-Z0-9]{5}\.\w{4}\.\w{2}$/.test(x.geoID) || x.geoID !== results[0].geoID ||
        (x.simpleGeo && x.simpleGeo !== x.geoID) ||
        (x.taxOfficeRef && x.taxOfficeRef !== x.geoID) ||
        clean(x.refID2) !== clean(results[0].refID2) ||
        x.webSuppression !== 0 || x.confidential !== 0 || x.confidentialName ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 || !x.pAccountID || !x.ownerID ||
        !/^\d{4}$/.test(x.pYear) || year < 1900 || year > new Date().getUTCFullYear() + 1 ||
        ![0,1].includes(x.valueReady)) throw invalidSourceRecord;
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).filter(Boolean).join(', ')
    // A literal 0 is the district's missing postal code, never a usable ZIP.
    const zip = clean(x.zip) === '0' ? '' : clean(x.zip)
    if (zip && !/^76\d{3}(?:-?\d{4})?$/.test(zip)) throw Error('Inconsistent Wise ZIP')
    const site = situs(line, clean(x.city), zip, clean([x.legalDescription, x.additionalLegal].join(' ')))
    if (x.primarySitus !== 1 || !clean(x.streetName) || street !== clean(x.streetPrimary) || full !== clean(x.fullSitus) ||
        clean(x.streetNum) !== site.street_number || clean(x.streetPrefix) !== clean(site.street_pre_directional_text) ||
        (x.streetSuffix && clean(x.streetSuffix) !== clean(site.street_suffix_type)) ||
        (clean(x.streetSecondary) && !site.unit_identifier) || x.mhSpaceNum ||
        (clean(x.condoUnit) && clean(x.condoUnit) !== site.unit_identifier) ||
        clean(x.state) !== 'TX' || x.international || (x.country && !['US','USA','UNITED STATES'].includes(clean(x.country))) ||
        (address && JSON.stringify(site) !== JSON.stringify(address))) throw invalidSourceRecord;
    address = site
    const rows = years.get(year) || []
    if (rows.some(r => r.ownerID === x.ownerID || r.pAccountID === x.pAccountID ||
        ['valueReady','legalDescription','additionalLegal','legalAcreage','block','lot','tract','longitude',
          'latitude','zoning','deedDt','landValue','improvementValue','appraisedValue','marketValue']
          .some(k => clean(r[k]) !== clean(x[k])))) throw invalidSourceRecord;
    rows.push(x)
    years.set(year, rows)
    if (x.valueReady) {
      const values = [x.landValue, x.improvementValue, x.marketValue, x.appraisedValue]
      if (!values.every(v => Number.isSafeInteger(v) && v >= 0) ||
          x.landValue + x.improvementValue !== x.marketValue || x.appraisedValue > x.marketValue)
        throw Error('Inconsistent valuation')
    }
    if (!current || year > Number(current.pYear)) current = x
  }
  if (!results.some(x => x.valueReady)) throw Error('No published roll')
  if (!(Number(current.latitude) > 32.98 && Number(current.latitude) < 33.45 &&
        Number(current.longitude) > -97.94 && Number(current.longitude) < -97.38))
    throw invalidSourceRecord;
  if (results.some(x => clean(x.deedDt) !== clean(current.deedDt))) throw Error('Conflicting last deed')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum, x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners, years }
}

const deedTypes = {
  WD: 'Warranty Deed', SP: 'Special Warranty Deed', QCD: 'Quitclaim Deed', GD: 'Gift Deed',
}

function transfers({ results }, id, current) {
  if (!Array.isArray(results)) throw Error('Missing deed history')
  const days = new Map()
  const seen = new Set()
  for (const row of results) {
    const key = String(row.deedID)
    if (!/^[1-9]\d*$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw invalidSourceRecord;
    seen.add(key)
    // Wise imported older deed rows as OT. Require a specific reference
    // and distinct transfer parties. Blank index stubs do not prove a transfer.
    const documented = /[1-9]/.test(row.instrumentNum) ||
      (/[1-9]/.test(row.volume || row.book) && /[1-9]/.test(row.page))
    const kind = clean(row.deedDescription)
    if (row.deedType === 'AH' && kind === 'AFFIDAVIT OF HEIRSHIP') continue
    if (row.deedType === 'OT' && kind === 'OT') {
      if (!documented || !clean(row.buyer) || !clean(row.seller) || [row.buyer, row.seller].some(v => /^(?:UNKNOWN|CONFIDENTIAL|REDACTED)$/.test(clean(v))) || clean(row.buyer) === clean(row.seller)) continue
    } else if (!Object.hasOwn(deedTypes, row.deedType) || kind !== clean(deedTypes[row.deedType])) {
      throw Error('Unverified or conflicting deed type')
    }
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1901-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw invalidSourceRecord;
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if ((current.deedDt || dates.length) && current.deedDt?.split(' ')[0] !== dates[0])
    throw Error('Deed history conflicts with current roll')
  return { days, dates }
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
  const name = clean(label).replace(/ (?:ET UX|ET AL|MRS|\(DECEASED\))$/, '')
  if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|TRUSTEE|TRUST|FANNIE MAE|FREDDIE MAC|MORTGAGE|CONCEPTS|USA|HOUSING|GOVERNMENT|DEPT|ET ?AL|HUD|MRS|FAMILY)\b/.test(name)) return []
  if (/\b(?:LLC|LTD|LP|INC|CORP|CORPORATION|BANK|BANK TEXAS|SAVINGS & LOAN ASSOC|BANK OF .+ NA)\.?$/.test(name))
    return [['company', { name, sunbiz_document_number: null }]]
  if (/\b(?:LAND|ESTATES?|HOMES|PARTNERS|BROTHERS|SECRETARY|DEVELOPMENT|BANK|OF|THE|AND)\b/.test(name)) return []
  // Wise CAD file-as labels are surname first. A trailing given name after &
  // without its own surname never establishes a second complete name.
  const part = name.split(' & ')[0]
  const m = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: (?!JR$|SR$|II$|III$|IV$)([A-Z]+))?(?: (JR|SR|II|III|IV))?$/.exec(part)
  return m ? [['person', person(m[2], m[3], m[1], m[4])]] : []
}

function mailing(x) {
  if (x.addrState !== 'TX' || !clean(x.addrCity) || !clean(x.addrZip)) return
  try {
    const line = [x.addrDeliveryLine, x.addrUnitDesignator].map(clean).filter(Boolean).join(' ')
    const parsed = line.replace(/ BOULEVARD\b/, ' BLVD').replace(/ STREET$/, ' ST').replace(/ DRIVE$/, ' DR').replace(/ TRAIL$/, ' TRL')
      .replace(/ NORTH /, ' N ').replace(/ SOUTH /, ' S ')
    const a = situs(parsed, clean(x.addrCity), clean(x.addrZip), '')
    if (clean(x.addrUnitDesignator) && !a.unit_identifier) return
    delete a.county_name
    return a
  } catch { return undefined }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (![1,2].includes(captures.length)) throw invalidSourceRecord;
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
  const field = Object.keys(request?.json || {})[0]
  const id = request?.json?.[field]?.value
  if (
    request?.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    input.captures.sourceUrl !== request.url || request.method !== 'POST' ||
    request.multiValueQueryString ||
    !validId(id) || field !== 'pid' ||
    Object.keys(request.json).length !== 1 ||
    Object.keys(request.json[field]).length !== 2 ||
    request.json[field].operator !== '='
  )
    throw invalidSourceRecord;
  const { current, address, owners, years } = rollOf(JSON.parse(await readCapture('roll')), id)
  if (!requests.deeds && (captures.length !== 1 || current.deedDt)) throw invalidSourceRecord;
  if (requests.deeds && (requests.deeds.method !== 'GET' || requests.deeds.multiValueQueryString ||
      requests.deeds.url !== 'https://prod-container.trueprodigyapi.com/public/property/' + current.pid + '/deeds'))
    throw Error('Deed parcel mismatch')
  const { days, dates } = !requests.deeds ? { dates: [] } : transfers(JSON.parse(await readCapture('deeds')), String(current.pid), current)
  const legal = [current.legalDescription, current.additionalLegal].map(text).filter(Boolean).join(' ')
  const property = {
    parcel_identifier: id,
    property_type: current.condoUnit ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (clean(current.zoning)) property.zoning = clean(current.zoning)
  const plat = /^(.+? (?:ADDITION|ESTATES|BRANCH)(?: PH\w+)?)(?: BLK| LOT| [\d.]+ ACRES|$)/i.exec(legal)
  const subdivision = /^(.+?) BLK /.exec(legal)
  if (plat || subdivision) property.subdivision = (plat || subdivision)[1]
  const legalLot = /\bLOT ([A-Z0-9-]+)(?: [\d.]+ ACRES|$)/i.exec(legal)?.[1]
  const legalBlock = /\bBLK ((?:PT )?[A-Z0-9-]+)\b/i.exec(legal)?.[1]
  const printedArea = /\b([\d.]+) ACRES$/.exec(legal)?.[1]
  if ((legalBlock && current.block && legalBlock !== current.block) ||
      (printedArea && current.legalAcreage && Number(printedArea) !== Number(current.legalAcreage)))
    throw Error('Conflicting legal description')
  await emit('property', 'property', property, 'roll')
  await emit('normalized_address', 'normalized_address', address, 'roll')
  await link('property_has_address', 'property', 'normalized_address')
  if (legalLot && current.lot && !legalLot.split(' & ').includes(clean(current.lot)))
    throw invalidSourceRecord;
  const location = { lot: legalLot || current.lot || null, block: current.block || /\bBLK ((?:PT )?[A-Z0-9-]+)\b/i.exec(legal)?.[1] || null, range: null, township: null, section: null }
  location.latitude = Number(current.latitude)
  location.longitude = Number(current.longitude)
  await emit('location', 'location', location, 'roll')
  await link('property_has_location', 'property', 'location')
  const fileSource = requests.deeds ? 'deeds' : 'roll'
  await emit('file', 'file', { name: 'Wise CAD ' + fileSource + ' ' + id, original_url: requests[fileSource].url }, fileSource)
  await link('property_has_file', 'property', 'file')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'roll')
  await link('property_has_parcel', 'property', 'parcel')
  await emit('geometry', 'geometry', { latitude: location.latitude, longitude: location.longitude }, 'roll')
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const acres = Number(current.legalAcreage || printedArea)
  if (acres > 0 && Number.isFinite(acres)) {
    await emit('lot', 'lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    }, 'roll')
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
  const owned = new Set()
  for (const [i, owner] of owners.entries()) {
    const people = parties(owner.name)
    const spouse = clean(owner.spouseFirstName)
    const surname = clean(owner.spouseLastName)
    const other = clean(owner.name).split(' & ')[1]
    if (people[0]?.[0] === 'person' && /^[A-Z][A-Z'-]+(?: [A-Z])?$/.test(spouse) &&
        /^[A-Z][A-Z'-]+$/.test(surname) && other) {
      // Require the separately named spouse to be present in the owner label.
      const same = surname === clean(people[0][1].last_name)
      const named = other.endsWith(' ' + surname) ? other.slice(0,-surname.length-1) : same ? other : ''
      const [first, middle] = named.split(' ')
      if (named === spouse || (first === spouse && /^[A-Z]$/.test(middle)))
        people.push(['person', person(first, middle, surname)])
    }
    const mail = mailing(owner)
    const mailKey = 'normalized_address_mail_' + i
    if (mail && people.length) await emit('normalized_address', mailKey, mail, 'roll')
    for (const [type, data] of people) {
      const key = await partyKey(type, data, 'roll')
      if (owned.has(key)) throw Error('Ambiguous duplicate owner')
      owned.add(key)
      await link(type + '_has_property', key, 'property')
      if (mail) await link(type + '_has_mailing_address', key, mailKey)
    }
  }
  // Repeated owner rows have already been checked for identical valuations.
  for (const [year, [x]] of years) {
    if (!x.valueReady) continue
    const key = 'tax_' + year
    await emit('tax', key, {
      tax_year: year, property_land_amount: x.landValue, property_building_amount: x.improvementValue,
      property_market_value_amount: x.marketValue, property_assessed_value_amount: x.appraisedValue,
      period_start_date: null, period_end_date: null, monthly_tax_amount: null,
    }, 'roll')
    await link('property_has_tax', 'property', key)
  }
  for (const [index, day] of dates.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'deeds')
    await link('property_has_sales_history', 'property', sale)
    const linked = new Set()
    const references = new Set()
    for (const row of days.get(day)) {
      const deed = {}
      const kind = deedTypes[row.deedType]
      if (kind) deed.deed_type = kind
      // Alphabetic clerk codes and all-zero references are not document numbers.
      for (const [src, field] of [['instrumentNum','instrument_number'],['book','book'],['page','page'],['volume','volume']]) {
        if (/^[A-Z0-9-]+$/i.test(text(row[src])) && /[1-9]/.test(row[src])) deed[field] = text(row[src])
      }
      if (Object.keys(deed).length && !references.has(JSON.stringify(deed))) {
        references.add(JSON.stringify(deed))
        const deedKey = 'deed_' + row.deedID
        await emit('deed', deedKey, deed, 'deeds')
        await link('sales_history_has_deed', sale, deedKey)
        await link('deed_has_file', deedKey, 'file')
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
