const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function situs(a) {
  const number = upper(a.streetnum)
  const pre = upper(a.streetpre)
  const suffix = upper(a.streetsuf)
  const city = upper(a.streetcity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.streetzip))
  const raw = upper(a.streetnam)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const street = unit ? raw.slice(0, unit.index) : raw
  const missing = /\b(?:NONE|NA|N A|UNDEFINED|TEST|PLACEHOLDER|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.streetstat) !== 'TX' || !city || !zip || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (text(a.streetzip) && (!zip || /^(00000|99999)$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && !/^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(suffix)))
    throw invalidSourceRecord;
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Ellis', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: null, unit_identifier: unit?.[1] || null,
  }
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

// Only the primary property fields establish the situs. Validate every roll
// row, including future rolls, against its own component and display fields.
function rollOf({ results, totalProperty }, id) {
  if (!Array.isArray(results) || !results.length || results.length !== totalProperty?.propertyCount)
    throw Error('Incomplete Ellis roll')
  const years = new Map()
  let current, address
  for (const x of results) {
    const year = Number(x.pYear)
    if (String(x.pid) !== id ||
        !clean(x.geoID) || x.geoID !== results[0].geoID || (x.simpleGeo && x.simpleGeo !== x.geoID) ||
        x.confidential !== 0 || x.confidentialName || x.webSuppression !== 0 ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 ||
        ![0,1].includes(x.valueReady) || !/^\d{4}$/.test(x.pYear) || year < 1900 ||
        year > new Date().getUTCFullYear() + 1 || !x.ownerID || !x.pAccountID)
      throw invalidSourceRecord;
    // The same PID can have multiple owner accounts with different tax
    // office references. Reject duplicate rows or disagreements on the site.
    const rows = years.get(year) || []
    if (rows.some(r => r.ownerID === x.ownerID || r.pAccountID === x.pAccountID ||
        ['valueReady','legalDescription','additionalLegal','legalAcreage','block','lot','tract',
          'longitude','latitude','deedDt','useCd','zoning'].some(k => clean(r[k]) !== clean(x[k]))))
      throw invalidSourceRecord;
    rows.push(x)
    years.set(year, rows)
    if (x.valueReady && (!current || x.pYear > current.pYear)) current = x
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).join(', ')
    const unit = /^(?:APT |UNIT |SUITE |STE |#\s*)([A-Z0-9-]+)$/.exec(clean(x.streetSecondary))?.[1]
    const legal = clean(x.legalDescription)
    if (x.primarySitus !== 1 || street !== clean(x.streetPrimary) || full !== clean(x.fullSitus) ||
        x.international || (x.country && !['US','USA','UNITED STATES'].includes(clean(x.country))) ||
        !clean(x.city) || !clean(x.zip) || x.mhSpaceNum || (clean(x.streetSecondary) && !unit) ||
        (clean(x.condoUnit) && clean(x.condoUnit) !== unit) ||
        (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && (!unit || [...legal.matchAll(/\bUNIT #?([A-Z0-9-]+)/g)].some(m => m[1] !== unit))))
      throw invalidSourceRecord;
    const site = situs({
      streetnum: x.streetNum, streetpre: x.streetPrefix, streetnam: x.streetName,
      streetsuf: x.streetSuffix, streetcity: x.city, streetstat: x.state, streetzip: x.zip,
    })
    if (site.unit_identifier) throw invalidSourceRecord;
    if (unit && /^(?:0+|NA|NULL|UNKNOWN|TBD|NONE|X+|-+)$/.test(unit)) throw invalidSourceRecord;
    site.unit_identifier = unit || null
    if (address && JSON.stringify(site) !== JSON.stringify(address)) throw invalidSourceRecord;
    address = site
  }
  if (!current) throw Error('No published roll')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum,x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners }
}

function transfers({ results }, id, current) {
  if (!Array.isArray(results) || !results.length) throw Error('Missing Ellis deed history')
  const days = new Map()
  const seen = new Set()
  for (const row of results) {
    const key = String(row.deedID)
    if (!/^[1-9]\d*$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw invalidSourceRecord;
    seen.add(key)
    if (!row.deedDt || clean(row.deedDescription) === 'DO NOT USE') continue
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1900-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw invalidSourceRecord;
    const description = clean(row.deedDescription)
    // Historical conversions are labeled Other. Require a named grantee
    // and either a grantor or a nonzero book reference before treating these as transfers.
    if (!/^(?:DEED|WARRANTY DEED|SPECIAL WARRANTY DEED|QUITCLAIM DEED|GIFT DEED)$/.test(description) &&
        !(description === 'OTHER' && clean(row.buyer) && (clean(row.seller) || (/[1-9]/.test(row.volume) && /[1-9]/.test(row.page))))) continue
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if (!dates.length || !current.deedDt || current.deedDt.split(' ')[0] !== dates[0])
    throw Error('Latest Ellis deed conflicts with roll or is missing')
  return { days, dates }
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
  if (requests.deeds?.method !== 'GET' || requests.deeds.multiValueQueryString ||
      requests.deeds.url !== 'https://prod-container.trueprodigyapi.com/public/property/' + id + '/deeds')
    throw invalidSourceRecord;
  const { current, address } = rollOf(JSON.parse(await readCapture('roll')), id)
  const { days, dates } = transfers(JSON.parse(await readCapture('deeds')), id, current)
  const legal = [current.legalDescription, current.additionalLegal].map(text).filter(Boolean).join(' ')
  const property = {
    parcel_identifier: id,
    property_type: current.condoUnit ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (clean(current.zoning)) property.zoning = clean(current.zoning)
  if (['RESIDENCE','MOBILE HOME'].includes(clean(current.useCd))) property.property_usage_type = 'Residential'
  if (clean(current.useCd) === 'MOBILE HOME') property.structure_form = 'MobileHome'
  const subdivision = /^(?:LOT (?:PT )?\S+(?: & \S+)? (?:BLK \S+ )?|\d+ (?:\d+|[A-Z]) )(.+?)(?: (?:\d*\.)?\d+ AC(?:RES)?)?$/i.exec(legal)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property, 'roll')
  await emit('normalized_address', 'normalized_address', address, 'roll')
  await link('property_has_address', 'property', 'normalized_address')
  const location = { lot: current.lot || null, block: current.block || null, range: null, township: null, section: null }
  if (current.latitude || current.longitude) {
    const lat = Number(current.latitude), lon = Number(current.longitude)
    if (!(lat > 31.9 && lat < 32.7 && lon > -97.2 && lon < -96.3)) throw Error('Invalid Ellis coordinates')
    location.latitude = lat
    location.longitude = lon
  }
  if (location.latitude || location.lot || location.block) {
    await emit('location', 'location', location, 'roll')
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', 'file', { name: 'Ellis CAD deeds ' + id, original_url: requests.deeds.url }, 'deeds')
  await link('property_has_file', 'property', 'file')
  for (const [index, day] of dates.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'deeds')
    // The Sales History schema permits one primary link. Other transfer dates retain source links.
    if (index === 0) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file')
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
