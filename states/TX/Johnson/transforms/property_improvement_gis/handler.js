const clean = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
function address(line, city) {
  const match = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (RD|DR|ST|LN|CT|TRL|AVE|BLVD|CIR|PL|CV|WAY|HWY|PKWY|LOOP|TER|PASS|WALK|RUN|BND|VW|TRCE|PATH|XING))?(?: ([NS][EW]?|[EW]))?(?: (?:# ?|UNIT #?|APT #?|STE #?|SUITE #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  const bad = /\b(?:NONE|NA|N A|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDEFINED|INVALID|PLACEHOLDER|PENDING|REDACTED|CONFIDENTIAL|VACANT|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|TEST|X+)\b/
  if (!match || bad.test(line) || (city && (!/^[A-Z][A-Z '-]+$/.test(city) || bad.test(city))) ||
      !/[A-Z]/.test(match[3]) || /\b(?:APT|STE|UNIT|BLDG|BUILDING|SUITE|LOT|[NS][EW]?|[EW]|P\.?O\.? BOX)\b/.test(match[3]) ||
      /^0+$/.test(match[6])) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return data.features.map(({ attributes }) => {
    const site = {}, permit = {}
    for (const [key, v] of Object.entries(attributes)) {
      if (key.startsWith('gis101.DBO.Address.')) site[key.split('.').pop()] = v
      if (key.startsWith('gis101.dbo.vw_Pemit_Issued_RollingYear.')) permit[key.split('.').pop()] = v
    }
    if (!permit.PERMIT_NO || !Number.isSafeInteger(permit.ISSUED) || permit.ISSUED <= 0 ||
        permit.ISSUED % 86400000 !== 0) throw invalidSourceRecord;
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
  if (rows.length !== 1) throw invalidSourceRecord;
  const { site, permit: p } = rows[0]
  if (!supported(p) || p.PERMIT_NO !== id || site.ADDRESS_SUBTYPE !== 'Physical Address' ||
      !clean(site.ADDRESS) || clean(site.ADDRESS) !== clean(p.SITE_ADDR_JOIN) ||
      clean(site.ADDRESS) !== clean(p.SITE_ADDR) || (clean(site.ADDRESS_ALT) && clean(site.ADDRESS_ALT) !== clean(site.ADDRESS)) ||
      (p.SITE_APN && (!/^CPL\d+$/.test(p.SITE_APN) || site.CPL_FACILITYID !== p.SITE_APN)))
    throw invalidSourceRecord;
  const situs = address(clean(p.SITE_ADDR), null)
  if (clean(site.UNIT_TYPE) && !situs.unit_identifier) throw invalidSourceRecord;
  return { p, situs }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('permit'))
  const id = records(data)[0]?.permit.PERMIT_NO
  const { p, situs } = checked(data, id)
  const q = request.multiValueQueryString
  const expected = query(whereNumber(id))
  if (request.url !== url || request.method !== 'GET' || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k,v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Permit query and response disagree')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  const subtype = clean(p.PermitSubType)
  // Applicant is not a contractor designation. Project value is not a fee.
  await emit('property_improvement', {
    permit_number: id, permit_issue_date: day(p.ISSUED), improvement_status: 'Permitted',
    improvement_type: p.PermitType === 'RESIDENTIAL' ? 'ResidentialConstruction' : 'CommercialConstruction',
    improvement_action: subtype === 'NEW' ? 'New' : subtype === 'REMODEL' ? 'Alteration' :
      subtype === 'ADDITION' ? 'Addition' : null,
    completion_date: null, contractor_type: null,
  })
  await emit('normalized_address', situs)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (p.SITE_APN) {
    await emit('parcel', { parcel_identifier: p.SITE_APN })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  await emit('file', { name: 'City of Burleson permit ' + id, document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27') })
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
