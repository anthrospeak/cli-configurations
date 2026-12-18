const clean = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
function address(line, city) {
  const match = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (RD|DR|ST|LN|CT|TRL|AVE|BLVD|CIR|PL|CV|WAY|HWY|PKWY|LOOP|TER|PASS|WALK|RUN|BND|VW|TRCE|PATH|XING))?(?: ([NS][EW]?|[EW]))?(?: (?:# ?|UNIT #?|APT #?|STE #?|SUITE #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  const bad = /\b(?:NONE|NA|N A|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDEFINED|INVALID|PLACEHOLDER|PENDING|REDACTED|CONFIDENTIAL|VACANT|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|TEST|X+)\b/
  if (!match || bad.test(line) || (city && (!/^[A-Z][A-Z '-]+$/.test(city) || bad.test(city))) ||
      !/[A-Z]/.test(match[3]) || /\b(?:APT|STE|UNIT|BLDG|BUILDING|SUITE|LOT|[NS][EW]?|[EW]|P\.?O\.? BOX)\b/.test(match[3]) ||
      /^0+$/.test(match[6])) throw Error('Unresolved property street or unit')
  const [, number, pre, street, suffix, post, unit] = match
  const route = /^(?:COUNTY ROAD|CR|FM|SH|HWY|STATE HIGHWAY) ([1-9]\d*[A-Z]?)$/.exec(street)
  if (!suffix && !route) throw Error('Ambiguous street format')
  return { country_code: 'US', state_code: 'TX', county_name: 'Johnson', city_name: city || null,
    postal_code: null, plus_four_postal_code: null, street_number: number, street_name: street,
    street_pre_directional_text: pre || null, street_post_directional_text: post || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    route_number: route?.[1] || null, unit_identifier: unit || null }
}
// Burleson extends north into Tarrant. Limit the point query to the interior
// of Johnson County. Use the same spatial predicate for list and detail.
const url = 'https://gis.burlesontx.com/server/rest/services/Economic_Development/Economic_Development_Activity/MapServer/0/query'
const query = where => ({
  where: [where], outFields: ['*'], f: ['json'], returnGeometry: ['false'],
  geometry: ['-97.45,32.42,-97.20,32.52'], geometryType: ['esriGeometryEnvelope'],
  inSR: ['4326'], spatialRel: ['esriSpatialRelIntersects'],
})
const day = ms => new Date(ms).toISOString().slice(0, 10)
const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && day(Date.parse(s)) === s
const number = s => typeof s === 'string' && /^(?:RES|COMM)\d{2}-\d{4,6}$/.test(s)
const whereNumber = id => "PERMIT_NO = '" + id + "'"

function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Burleson permit response')
  return data.features.map(({ attributes }) => {
    const site = {}, permit = {}
    for (const [key, v] of Object.entries(attributes)) {
      if (key.startsWith('gis101.DBO.Address.')) site[key.split('.').pop()] = v
      if (key.startsWith('gis101.dbo.vw_Pemit_Issued_RollingYear.')) permit[key.split('.').pop()] = v
    }
    if (!permit.PERMIT_NO || !Number.isSafeInteger(permit.ISSUED) || permit.ISSUED <= 0 ||
        permit.ISSUED % 86400000 !== 0) throw Error('Missing permit number or issue date')
    return { site, permit }
  })
}
function supported(p) {
  return number(p.PERMIT_NO) && p.STATUS === 'ISSUED' &&
    ((p.PermitType === 'RESIDENTIAL' && p.PERMIT_NO.startsWith('RES')) ||
     (p.PermitType === 'COMMERCIAL' && p.PERMIT_NO.startsWith('COMM')))
}
function checked(data, id) {
  const rows = records(data)
  if (rows.length !== 1) throw Error('Missing or ambiguous Burleson permit')
  const { site, permit: p } = rows[0]
  if (!supported(p) || p.PERMIT_NO !== id || site.ADDRESS_SUBTYPE !== 'Physical Address' ||
      !clean(site.ADDRESS) || clean(site.ADDRESS) !== clean(p.SITE_ADDR_JOIN) ||
      clean(site.ADDRESS) !== clean(p.SITE_ADDR) || (clean(site.ADDRESS_ALT) && clean(site.ADDRESS_ALT) !== clean(site.ADDRESS)) ||
      (p.SITE_APN && (!/^CPL\d+$/.test(p.SITE_APN) || site.CPL_FACILITYID !== p.SITE_APN)))
    throw Error('Conflicting permit, street or site ID')
  const situs = address(clean(p.SITE_ADDR), null)
  if (clean(site.UNIT_TYPE) && !situs.unit_identifier) throw Error('Unresolved permit unit')
  return { p, situs }
}

async function request(tools, where) {
  const response = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(where) })
  if (response.status !== 200) throw Error('Burleson permits HTTP ' + response.status)
  return response
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || !date(from) || !date(to) || from > to)
    throw Error('Expected issue dates only')
  const result = []
  const seen = new Set()
  for (let d = from; d <= to;) {
    const next = day(Date.parse(d) + 86400000)
    const response = await request(tools, "ISSUED >= DATE '" + d + "' AND ISSUED < DATE '" + next + "'")
    for (const { permit: p } of records(response.json())) {
      if (day(p.ISSUED) !== d) throw Error('Unexpected issue date')
      if (!supported(p)) continue
      if (seen.has(p.PERMIT_NO)) throw Error('Duplicate permit number')
      seen.add(p.PERMIT_NO)
      result.push({ permit_number: p.PERMIT_NO, issue_date: d })
    }
    d = next
  }
  return result
}

export async function fetch({ input, tools, params }) {
  if (!input || Array.isArray(input) || Object.keys(params || {}).length ||
      Object.keys(input).sort().join() !== 'issue_date,permit_number' ||
      !number(input.permit_number) || !date(input.issue_date)) throw Error('Expected a Burleson list row')
  const reply = await request(tools, whereNumber(input.permit_number))
  const { p } = checked(reply.json(), input.permit_number)
  if (day(p.ISSUED) !== input.issue_date) throw Error('Burleson issue date changed')
  await tools.capture.save('permit', reply)
}
