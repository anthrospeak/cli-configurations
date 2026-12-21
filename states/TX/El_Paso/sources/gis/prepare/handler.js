const endpoint = 'https://gis.elpasotexas.gov/arcgis/rest/services/EPParcels/MapServer/0/query'
const text = v => (v ?? '').trim().replace(/\s+/g, ' ')
const upper = v => text(v).toUpperCase()
const valid = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const query = id => ({ where: ['PropID=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] })
const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNKNOWN|N A|NA|NONE GIVEN|UNDEFINED|NOT FOUND|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) #? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix = suffixes[last] || (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(last)
      ? last[0] + last.slice(1).toLowerCase() : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      placeholder.test(street) || /^(?:STREET|ROAD|ADDRESS|ST|RD|XX+|TBD)$/.test(street) ||
      / \d+$/.test(street) && !/^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) /.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw Error('Missing, placeholder or ambiguous address')
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(street)?.[1] || null }
}

function parcel(data, id) {
  const f = data.features?.[0]
  const a = f?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || !Number.isSafeInteger(a?.PropID) || String(a.PropID) !== id ||
      !/^[A-Z][A-Z0-9]{14}$/.test(text(a.PIDN)))
    throw Error('Expected one El Paso parcel with matching PropID')
  const number = upper(a.STRNUM)
  const street = upper(a.STREET)
  const type = upper(a.TYPE)
  if (!street || (type && !/^(?:DR|RD|AVE|ST|LN|BLVD|HWY|CT|PL|WAY|CIR|TRL|PKWY)$/.test(type)))
    throw Error('Invalid parcel street or type')
  const address = streetParts(number, '', street + (type ? ' ' + type : ''))
  // LOCADDRESS may describe the owner. Never import a suffix or unit from it.
  const other = /^(\d+[A-Z]?) (.+)$/.exec(upper(a.LOCADDRESS))
  if (!other) throw Error('Missing or ambiguous LOCADDRESS')
  const check = streetParts(other[1], '', other[2])
  for (const key of Object.keys(address)) {
    if (key === 'street_suffix_type' && !address[key]) continue
    if (address[key] !== check[key]) throw Error('Conflicting parcel addresses')
  }
  const legal = text(a.LEGAL_DESC)
  if (/\b(?:CONDO(?:S|MINIUMS?)?|APT|UNIT|SUITE)\b/i.test(legal))
    throw Error('Ambiguous unit in legal description')
  return { a, legal, address: { ...address, country_code: 'US', state_code: 'TX', county_name: 'El Paso',
    city_name: null, postal_code: null, plus_four_postal_code: null } }
}

async function acquireParcel({ input, tools, params }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id') ||
      !valid(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only parcel_id')
  const reply = await tools.http.request({ url: endpoint, method: 'GET', multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('El Paso parcel HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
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
