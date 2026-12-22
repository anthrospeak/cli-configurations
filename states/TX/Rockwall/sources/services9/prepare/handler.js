const endpoint =
  'https://services9.arcgis.com/9RjmpzvuPPeYSNdf/arcgis/rest/services/CAD_Data_to_Address_Lookup/FeatureServer/0/query'
const validId = (id) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (value) => text(value).toUpperCase()

function query(id) {
  return {
    where: ['pid=' + id],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    !validId(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    !Number.isSafeInteger(a?.pid) ||
    String(a.pid) !== id ||
    a.refid2 !== 'R' + id ||
    text(a.countycode) !== 'GRW'
  )
    throw Error('Expected one Rockwall CAD parcel matching both identifiers')
  return a
}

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
    throw Error('Missing, placeholder or ambiguous address')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.streetcity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.streetzip))
  const street = upper(a.streetnam)
  const tail = upper(a.streetsuf)
  const parts =
    /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) +#?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      tail,
    )
  if (
    !street ||
    !parts ||
    /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) ||
    (parts[1] &&
      !direction.test(parts[1]) &&
      / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) ||
    (text(a.streetstat) && upper(a.streetstat) !== 'TX') ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    placeholder.test(city) ||
    (text(a.streetzip) && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Missing or ambiguous Rockwall CAD situs')
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.streetnum), upper(a.streetpre), raw)
  const legal = [a.legaldesc, a.legaldesc2].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  if (suites.some((m) => m[1] !== address.unit_identifier)) throw Error('Missing or conflicting suite')
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) || address.unit_identifier || /\bUNIT +#/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some((m) => m[1] !== address.unit_identifier))
      throw Error('Missing or conflicting condo unit')
  }
  // The Rockwall parcel layer fixes the county and state, even when streetstat is empty.
  return {
    ...address,
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Rockwall',
    city_name: city || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a Rockwall CAD parcel_id string')
  const reply = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: query(input.parcel_id),
  })
  if (reply.status !== 200) throw Error('Rockwall CAD HTTP ' + reply.status)
  situs(parcel(reply.json(), input.parcel_id))
  await tools.capture.save('parcel', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
