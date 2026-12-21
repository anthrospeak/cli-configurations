const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()
const isGeo = v => /^[A-Z0-9]{5}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{4}-\d{2}$/.test(v)
const validId = v => typeof v === 'string' && (isGeo(v) || /^[1-9]\d{0,9}$/.test(v))

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|SH|(?:BUS )?HWY|FM STATE HIGHWAY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|NA|N A|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw invalidSourceRecord;
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw invalidSourceRecord;
  return {
    country_code: 'US', county_name: 'Hidalgo', state_code: 'TX', city_name: city || null,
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
        (isGeo(id) ? x.geoID !== id : String(x.pid) !== id) || !clean(x.geoID) || x.geoID !== results[0].geoID ||
        (x.simpleGeo && x.simpleGeo !== x.geoID.replace(/-/g, '')) ||
        (x.taxOfficeRef && x.taxOfficeRef !== x.geoID) ||
        x.webSuppression !== 0 || x.confidential !== 0 || x.confidentialName ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 || !x.pAccountID || !x.ownerID ||
        !/^\d{4}$/.test(x.pYear) || year < 1900 || year > new Date().getUTCFullYear() + 1 ||
        ![0,1].includes(x.valueReady)) throw invalidSourceRecord;
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).filter(Boolean).join(', ')
    const site = situs(line, clean(x.city), clean(x.zip), clean([x.legalDescription, x.additionalLegal].join(' ')))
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
    if (x.valueReady && (!current || year > Number(current.pYear))) current = x
  }
  if (!current) throw Error('No published roll')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum, x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners, years }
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
    if (!row.deedDt) continue
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1900-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw invalidSourceRecord;
    // An affidavit records heirship, not the date title passed.
    if (row.deedType === 'AOH' && clean(row.deedDescription) === 'AFFIDAVIT OF HEIRSHIP') continue
    // Historical conversions require documentary references and different named parties.
    const documented = /[1-9]/.test(row.instrumentNum) || (/[1-9]/.test(row.volume) && /[1-9]/.test(row.page))
    if (row.deedType === 'CONV') {
      if (!documented || !clean(row.buyer) || !clean(row.seller) || clean(row.buyer) === clean(row.seller)) continue
    } else if (!['WD','GWD','WDV','SWD','QCD','GD','WIL','TD','DEED'].includes(row.deedType)) {
      throw Error('Unrecognized dated instrument')
    }
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if ((current.deedDt || dates.length) && current.deedDt?.split(' ')[0] !== dates[0])
    throw Error('Deed history conflicts with current roll')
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
  const field = Object.keys(request?.json || {})[0]
  const id = request?.json?.[field]?.value
  if (
    request?.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    !validId(id) || field !== (isGeo(id) ? 'geoID' : 'pid') ||
    Object.keys(request.json).length !== 1 ||
    Object.keys(request.json[field]).length !== 2 ||
    request.json[field].operator !== '='
  )
    throw invalidSourceRecord;
  const { current, address } = rollOf(JSON.parse(await readCapture('roll')), id)
  if (requests.deeds?.method !== 'GET' || requests.deeds.multiValueQueryString ||
      requests.deeds.url !== 'https://prod-container.trueprodigyapi.com/public/property/' + current.pid + '/deeds')
    throw Error('Deed parcel mismatch')
  const { days, dates } = transfers(JSON.parse(await readCapture('deeds')), String(current.pid), current)
  const legal = [current.legalDescription, current.additionalLegal].map(text).filter(Boolean).join(' ')
  const property = {
    parcel_identifier: id,
    property_type: current.condoUnit ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (clean(current.zoning)) property.zoning = clean(current.zoning)
  if (['RESIDENCE','MOBILE HOME'].includes(clean(current.useCd))) property.property_usage_type = 'Residential'
  if (clean(current.useCd) === 'MOBILE HOME') property.structure_form = 'MobileHome'
  const plat = /^([A-Z][A-Z '.&-]*?) LOT [A-Z0-9-]+(?: & [A-Z0-9-]+)*(?: BLK [A-Z0-9-]+)?$/i.exec(legal)
  if (plat) property.subdivision = plat[1]
  const legalLot = /\b(?:LOT|LT) ([A-Z0-9-]+(?: & [A-Z0-9-]+)*)(?: BLK\b|$)/i.exec(legal)?.[1]
  await emit('property', 'property', property, 'roll')
  await emit('normalized_address', 'normalized_address', address, 'roll')
  await link('property_has_address', 'property', 'normalized_address')
  if (legalLot && current.lot && !legalLot.split(' & ').includes(clean(current.lot)))
    throw invalidSourceRecord;
  const location = { lot: legalLot || current.lot || null, block: current.block || /\bBLK ([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null, range: null, township: null, section: null }
  if (current.latitude || current.longitude) {
    const lat = Number(current.latitude), lon = Number(current.longitude)
    if (!(lat > 25.9 && lat < 27 && lon > -98.7 && lon < -97.7)) throw Error('Invalid Hidalgo coordinates')
    location.latitude = lat
    location.longitude = lon
  }
  if (location.latitude || location.lot || location.block) {
    await emit('location', 'location', location, 'roll')
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', 'file', { name: 'Hidalgo CAD deeds ' + id, original_url: requests.deeds.url }, 'deeds')
  await link('property_has_file', 'property', 'file')
  if (!dates.length) throw Error('No dated transfer')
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
