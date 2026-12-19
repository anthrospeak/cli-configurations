const base = 'https://gis.elpasotexas.gov/arcgis/rest/services/Planning/'
const layers = {
  BRNN: { url: base + 'NewResidential/FeatureServer/1/query', field: 'Issued_Dat', use: 'Residential' },
  BCNN: { url: base + 'NewCommercial/FeatureServer/0/query', field: 'ISSUEDATE', use: 'Commercial' },
}
const day = ms => new Date(ms).toISOString().slice(0, 10)
const validDate = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && day(Date.parse(v)) === v
const text = v => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
function layerFor(id) {
  if (typeof id !== 'string' || !/^(BRNN|BCNN)\d{2}-\d{5}$/.test(id)) throw Error('Unexpected permit number')
  return layers[id.slice(0, 4)]
}
const query = (where, fields) => ({ where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] })
const byPermit = id => query("B1_ALT_ID = '" + id + "'", '*')
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Failed or truncated El Paso permit query')
  return data.features.map(f => f.attributes)
}
function listed(a) {
  const layer = layerFor(a.B1_ALT_ID)
  const ms = a[layer.field]
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > Date.now() || ms % 86400000 !== 0)
    throw Error('Invalid permit issue date')
  return { permit_number: a.B1_ALT_ID, issue_date: day(ms) }
}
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

function detail(data, id, issue) {
  const rows = records(data)
  const a = rows[0]
  if (rows.length !== 1 || a?.B1_ALT_ID !== id || listed(a).issue_date !== issue)
    throw Error('Missing, conflicting or changed permit')
  const residential = layerFor(id) === layers.BRNN
  const type = text(a.Record_Typ)
  if (residential ? !['NEW CONSTRUCTION', 'NEW RESIDENTIAL'].includes(type)
    : (type && !/^COMMERCIAL\/NEW\//.test(type)) || !/^NEW\b/.test(text(a.Match_addr)))
    throw Error('Conflicting permit category')
  const raw = text(residential ? a.Street_Add : a.Address)
  const match = /^([1-9]\d*[A-Z]?) (.+)$/.exec(raw)
  if (!match || (!residential && ((text(a.SITEADDR_S) && text(a.SITEADDR_S) !== raw) ||
      (a.StreetNum && String(a.StreetNum) !== match[1]) ||
      (text(a.StreetName) && text(a.StreetName) !== match[2]))))
    throw Error('Missing or conflicting site address')
  const street = streetParts(match[1], '', match[2])
  const unit = text(a.Unit_Suite).replace(/^(?:(?:UNIT|APT|SUITE|STE) +)?#? */, '')
  if (text(a.Unit_Suite) && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      placeholder.test(unit) || /^0+$/.test(unit) || (street.unit_identifier && street.unit_identifier !== unit)))
    throw Error('Invalid or conflicting unit')
  // The fields named B1_SITUS_Z and StreetZIP contain years on historical records.
  const zip = text(residential ? a.B1_SITUS_Z : a.StreetZIP)
  const postal = /^(79[89]\d{2})(?:-?(\d{4}))?$/.exec(zip)
  if (zip && !/^(?:19|20)\d\d$/.test(zip) && !postal) throw Error('Invalid permit ZIP')
  const address = { ...street, unit_identifier: unit || street.unit_identifier, country_code: 'US',
    state_code: 'TX', county_name: 'El Paso', city_name: null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null }
  return { a, address }
}

async function request(tools, layer, multiValueQueryString) {
  const reply = await tools.http.request({ method: 'GET', url: layer.url, multiValueQueryString })
  if (reply.status !== 200) throw Error('El Paso permits HTTP ' + reply.status)
  return reply
}

export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('Expected only inclusive issue dates')
  const results = new Map()
  for (const [prefix, layer] of Object.entries(layers)) {
    const field = layer.field
    const next = day(Date.parse(to) + 86400000)
    const where = "B1_ALT_ID LIKE '" + prefix + "%' AND " + field + " >= DATE '" + from +
      "' AND " + field + " < DATE '" + next + "'"
    const reply = await request(tools, layer, query(where, 'B1_ALT_ID,' + field))
    for (const a of records(reply.json())) {
      const row = listed(a)
      if (layerFor(row.permit_number) !== layer || row.issue_date < from || row.issue_date > to ||
          results.has(row.permit_number)) throw Error('Conflicting permit list record')
      results.set(row.permit_number, row)
    }
  }
  return [...results.values()].sort((a, b) => a.permit_number.localeCompare(b.permit_number))
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params || {}).length || !input || Array.isArray(input) ||
      Object.keys(input).sort().join('|') !== 'issue_date|permit_number' || !validDate(input.issue_date))
    throw Error('Expected unchanged permit list row')
  const id = input.permit_number
  const reply = await request(tools, layerFor(id), byPermit(id))
  detail(reply.json(), id, input.issue_date)
  await tools.capture.save('permit', reply)
}
