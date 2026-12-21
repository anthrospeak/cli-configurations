function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
}

// Read only a single street and postal locality. Unknown formats fail rather
// than consuming another situs, a trailing address line or the mailing block.
function address(site) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9.' -]+?) (AV|AVE|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|WY|WAY|BLVD|BOULEVARD|CIR|PL|TER|LOOP|PKWY|HWY|TRL|CMN|SQ|PLZ|EXPY|ALY|PATH|PARK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))? (CAMPBELL|CUPERTINO|GILROY|LOS ALTOS HILLS|LOS ALTOS|LOS GATOS|MILPITAS|MONTE SERENO|MORGAN HILL|MOUNTAIN VIEW|PALO ALTO|SAN JOSE|SANTA CLARA|SARATOGA|SUNNYVALE|STANFORD|SAN MARTIN|ALVISO|NEW ALMADEN|REDWOOD ESTATES)(?: CA)? (9[45]\d{3})(?:-(\d{4}))?$/.exec(
      clean(site).toUpperCase(),
    )
  if (!match) throw Error('Missing or ambiguous situs')
  const [, number, pre, street, token, post, unit, city, zip, ext] = match
  if (
    !/[A-Z]/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNK|UNKNOWN|UNNAMED|PLACEHOLDER|PENDING|NA|UNDETERMINED|NONE|NULL|TBD|UNASSIGNED|VACANT|ADDRESS|UNAVAILABLE|APT|STE|SUITE|UNIT)\b|\b\d{5}\b|\b(?:AV|AVE|ST|RD|DR|LN|CT|WAY|BLVD) \d+\b/.test(
      street,
    ) ||
    (unit && /^(?:0+|NA|UNK|NONE|UNKNOWN|NULL|TBD|-+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      STREET: 'ST',
      ROAD: 'RD',
      DRIVE: 'DR',
      LANE: 'LN',
      COURT: 'CT',
      WY: 'WAY',
      BOULEVARD: 'BLVD',
    }[token] ?? token
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: city,
    county_name: 'Santa Clara',
    state_code: 'CA',
    country_code: 'US',
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip,
    plus_four_postal_code: ext && ext !== '0000' ? ext : null,
  }
}

const base =
  'https://geo.sanjoseca.gov/server/rest/services/PLN/PLN_Geocortex_Public_PRD/MapServer/'
function date(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}

function improvement(p, layer) {
  const work = clean([p.WORKDESC, p.FOLDERNAME].join(' '))
  const trades = clean(p.PERMITAPPROVAL)
  const type = /\b(PHOTOVOLTAIC|SOLAR)\b/i.test(work)
    ? 'Solar'
    : /RE-?ROOF/i.test(work)
      ? 'Roofing'
      : /WATER HEATER|PLUMBING|BATH TUB/i.test(work) || /^P-(?:4\. )?Complete$/i.test(trades)
        ? 'Plumbing'
        : /^E-(?:4\. )?Complete$/i.test(trades)
          ? 'Electrical'
          : /DEMOLITION/i.test(work)
            ? 'Demolition'
            : 'GeneralBuilding'
  const issued = date(p.ISSUEDATE)
  const final = p.FINALDATE == null ? null : date(p.FINALDATE)
  if (final && (final < issued || layer !== 340)) throw Error('Conflicting final date or status')
  // The layer distinguishes active and expired records. Trade approvals are
  // not final inspections. A final date alone does not name an inspection.
  const result = {
    permit_number: p.FOLDERNUM,
    permit_issue_date: issued,
    improvement_type: type,
    improvement_status: final ? 'Completed' : layer === 341 ? 'Permitted' : null,
    completion_date: null,
    contractor_type: null,
  }
  if (final) result.permit_close_date = final
  if (/R\/R WATER HEATER|\bREPLACEMENT\b/i.test(work)) result.improvement_action = 'Replacement'
  return result
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const req = captures[0].request,
    q = req.multiValueQueryString
  const obj = JSON.parse(await readCapture('permit'))
  if (
    obj.error ||
    obj.exceededTransferLimit ||
    !Array.isArray(obj.features) ||
    obj.features.length !== 1
  )
    throw invalidSourceRecord;
  const p = obj.features[0].attributes
  const code = /^PLN-(PBAC|PBEX|PBTH)-\d+$/.exec(p.ENTERPRISEID)?.[1]
  const layer = { PBAC: 341, PBEX: 342, PBTH: 340 }[code]
  const where =
    "ENTERPRISEID='" +
    p.ENTERPRISEID +
    "' AND FOLDERRSN='" +
    p.FOLDERRSN +
    "' AND FOLDERNUM='" +
    p.FOLDERNUM +
    "'"
  const expected = { where, outFields: '*', returnGeometry: 'false', f: 'json' }
  if (
    !layer ||
    typeof p.FOLDERRSN !== 'string' ||
    !/^\d{1,20}$/.test(p.FOLDERRSN) ||
    typeof p.FOLDERNUM !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(p.FOLDERNUM) ||
    req.method !== 'GET' ||
    req.url !== base + layer + '/query' ||
    Object.keys(q).length !== 4 ||
    Object.entries(expected).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v) ||
    input.captures.request_identifier !== p.ENTERPRISEID
  )
    throw invalidSourceRecord;
  const apn = p.APN
  if (typeof apn !== 'string' || !/^\d{8}$/.test(apn) || /^(?:0{8}|9{8})$/.test(apn))
    throw invalidSourceRecord;
  const site = /^([^,]+), (SAN JOSE CA 95\d{3}(?:-\d{4})?)$/.exec(clean(p.ADDRESS).toUpperCase())
  if (!site) throw invalidSourceRecord;
  const addr = address(site[1].trim() + ' ' + site[2])
  const facts = improvement(p, layer)
  const property = {
    parcel_identifier: apn,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (p.SUBDESC === 'Single-Family' && p.FOLDERDESC === '1 & 2 Family Detached Dwellings') {
    property.property_usage_type = 'Residential'
    property.structure_form = 'SingleFamilyDetached'
  }
  if (p.FOLDERDESC === 'Multiple Attached Dwellings') property.property_usage_type = 'Residential'
  const src = 'source_http_request_permit'
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function entity(id, data) {
    await writeJson(id, data)
    await link(id + '_has_source_http_request', id, src)
  }
  await writeJson(src, req)
  await link('source_http_request_has_source_document', src, input.capture_documents.permit)
  await entity('property', property)
  await entity('parcel', { parcel_identifier: apn })
  await entity('normalized_address', addr)
  await entity('property_improvement', facts)
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')

  // Keep the scope and combined trade labels with the record. Valuations
  // are not fees, and unit counts refer to the scope of this permit.
  const status = { 340: 'recent', 341: 'active', 342: 'expired' }[layer]
  const description = clean(p.FOLDERNAME).replace(/^.*?\([^)]*%\)\s*/, '')
  const scope = [
    p.WORKDESC,
    p.SUBDESC,
    p.PERMITAPPROVAL,
    description !== clean(p.FOLDERNAME) || /\bWH-R\b/i.test(description) ? description : null,
  ]
    .filter(Boolean)
    .join(', ')
  await entity('file', {
    name: 'San Jose building permit ' + p.FOLDERNUM + ' (' + status + ') ' + scope,
    document_type: 'BuildingPermit',
    original_url:
      req.url +
      '?where=' +
      encodeURIComponent(where).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const contractor = clean(p.CONTRACTOR)
  if (
    /\b(INC|LLC|CORP|PLUMBING|CONSTRUCTION|ELECTRIC|ENERGY OPERATIONS|ROOFING)\b/i.test(contractor)
  ) {
    await entity('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
