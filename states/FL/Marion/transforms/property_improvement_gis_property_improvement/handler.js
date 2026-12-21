const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(v) {
  if (typeof v !== 'string' || !/^[A-Z0-9][A-Z0-9+-]{3,29}$/.test(v) || !/[1-9]/.test(v))
    throw Error('Invalid Marion parcel identifier')
  return v
}
function situs(line, second = '', city = '', zip = '') {
  let street = clean(line).toUpperCase().replace(/\./g, '')
  const unknown =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|VACANT|REDACTED|CONFIDENTIAL|EXEMPT|NO ADDRESS|N\/A|UNK|UNAVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDISCLOSED|UNDEFINED|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO LOCATION|NO SITE ADDRESS|UNADDRESSED|UNDEVELOPED|UNRATED|UNLOCATED|NOT PROVIDED|NOT KNOWN|NO ROAD|NO ADDRESS ASSIGNED|TO BE DETERMINED|NO NAME|NO PHYSICAL ADDRESS|WITHHELD)\b/
  city = clean(city).toUpperCase()
  zip = clean(zip)
  if (
    unknown.test(street) ||
    unknown.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}$/.test(zip))
  )
    throw invalidSourceRecord;
  let unit = null
  const u = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE|APARTMENT)\s+|#)\s*#?([A-Z0-9-]+)$/
  const extra = clean(second).toUpperCase()
  const onStreet = street.match(u)
  if (onStreet) {
    unit = onStreet[1]
    street = street.slice(0, onStreet.index)
  }
  if (extra) {
    const m = extra.match(u)
    if (unit || !m || m.index !== 0) throw invalidSourceRecord;
    unit = m[1]
  }
  if (unit && (unknown.test(unit) || !/[A-Z0-9]/.test(unit))) throw invalidSourceRecord;
  if (/#|\b(?:UNIT|APT|STE|SUITE|APARTMENT|BLDG|LOT|PO BOX)\b/.test(street) || !/^[A-Z0-9 '-]+$/.test(street))
    throw invalidSourceRecord;
  const words = street.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing street number')
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  const long = {
    LANE: 'LN',
    ROAD: 'RD',
    PLACE: 'PL',
    COURSE: 'CRSE',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    STREET: 'ST',
    COURT: 'CT',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
  }
  const last = words.at(-1)
  const suffix =
    words.length > 1 &&
    'Ave Blvd Cir Ct Crse Dr Hwy Ln Loop Pl Pkwy Rd St Ter Trl Way Run Pass Sq Trce Path Xing Plz Gln'
      .split(' ')
      .find((k) => k.toUpperCase() === (long[last] || last))
  if (suffix) words.pop()
  if (
    !words.length ||
    /^(?:0+|NA|NONE|N A|TEST|TBD|TBA|NOT ON FILE)$/.test(words.join(' ')) ||
    words.some((w) => dir.test(w)) ||
    !/[A-Z1-9]/.test(words.join(''))
  )
    throw Error('Invalid street name')
  return {
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Marion',
    state_code: 'FL',
    country_code: 'US',
  }
}
const url =
  'https://gis.marionfl.org/public/rest/services/Applications/EPL_PermitReport_5YR/MapServer/0/query'
const where = (id) => "PERMITNUMBER='" + id + "'"
function permitId(p) {
  if (
    typeof p.PERMITNUMBER !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{2,49}$/.test(p.PERMITNUMBER) ||
    !/^Building Safety\b/.test(p.PERMIT_TYPE)
  )
    throw Error('Expected a Building Safety permit')
  return p.PERMITNUMBER
}
function values(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function permitAddress(p) {
  parcel(p.MAIN_PARCEL_NUMBER)
  let locality = clean(p.SITE_ADDRESS_LINE2).toUpperCase()
  const zip = locality.match(/\b(\d{5})$/)?.[1]
  if (zip) locality = locality.slice(0, -5).trim()
  const city = locality
    .replace(/\bFL(?:ORIDA)?$/, '')
    .trim()
    .replace(/,$/, '')
    .trim()
  if (/\b(?:FL|FLORIDA|UNIT|APT|STE)\b/.test(city)) throw invalidSourceRecord;
  return situs(p.SITE_ADDRESS_LINE1, '', city, zip)
}
// The county service publishes Eastern local calendar dates as epoch milliseconds.
// Current five-year report is entirely under the post-2007 US daylight saving rules.
function localDate(ms) {
  if (ms == null) return null
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1)) throw invalidSourceRecord;
  const y = new Date(ms).getUTCFullYear()
  const sunday = (m) => 1 + ((7 - new Date(Date.UTC(y, m, 1)).getUTCDay()) % 7)
  const summer = ms >= Date.UTC(y, 2, sunday(2) + 7, 7) && ms < Date.UTC(y, 10, sunday(10), 6)
  return new Date(ms - (summer ? 4 : 5) * 3600000).toISOString().slice(0, 10)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'record' || caps[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = caps[0].request
  const rows = values(JSON.parse(await readCapture('record')))
  if (rows.length !== 1) throw invalidSourceRecord;
  const p = rows[0],
    id = permitId(p),
    q = request.multiValueQueryString
  if (
    request.url !== url ||
    q?.where?.length !== 1 ||
    q.where[0] !== where(id) ||
    q.outFields?.[0] !== '*' ||
    input.captures.request_identifier !== id ||
    !localDate(p.APPLYDATE)
  )
    throw invalidSourceRecord;
  const address = permitAddress(p)

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.record)
  async function emit(type, row, name = type) {
    await writeJson(name, row)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('normalized_address', address)
  const work = clean(p.WORK_CLASS).toLowerCase()
  const types = [
    [/solar/, 'Solar'],
    [/roof/, 'Roofing'],
    [/electrical/, 'Electrical'],
    [/mechanical|hvac/, 'MechanicalHVAC'],
    [/plumbing/, 'Plumbing'],
    [/demolition/, 'Demolition'],
    [/pool|spa\b/, 'PoolSpaInstallation'],
    [/fence/, 'Fencing'],
    [/window|door/, 'ExteriorOpeningsAndFinishes'],
    [/addition/, 'BuildingAddition'],
    [/mobile home/, 'MobileHomeRV'],
    [/single family|residential/, 'ResidentialConstruction'],
    [/commercial/, 'CommercialConstruction'],
    [/irrigation/, 'LandscapeIrrigation'],
    [/screen enclosure/, 'ScreenEnclosure'],
    [/\bgas\b/, 'GasInstallation'],
  ]
  const improvement_type = types.find(([re]) => re.test(work))?.[1] || 'GeneralBuilding'
  const improvement_status =
    {
      final: 'Completed',
      complete: 'Completed',
      'certificate of completion': 'Completed',
      'certificate of occupancy': 'Completed',
      issued: 'Permitted',
      cancelled: 'Cancelled',
      canceled: 'Cancelled',
      'on hold': 'OnHold',
      applied: 'Planned',
      'in review': 'Planned',
    }[clean(p.PERMIT_STATUS).toLowerCase()] || null
  await emit('property_improvement', {
    permit_number: id,
    improvement_type,
    improvement_status,
    application_received_date: localDate(p.APPLYDATE),
    permit_issue_date: localDate(p.ISSUEDATE),
    permit_close_date: localDate(p.FINALED_DATE),
    completion_date: null,
    contractor_type: null,
  })
  await emit('parcel', { parcel_identifier: p.MAIN_PARCEL_NUMBER })
  await emit('property', {
    property_type: 'LandParcel',
    parcel_identifier: p.MAIN_PARCEL_NUMBER,
    property_legal_description_text: null,
    zoning: clean(p.MAIN_ZONE) || undefined,
  })
  await emit('file', {
    name: 'Marion County Building Safety permit ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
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
