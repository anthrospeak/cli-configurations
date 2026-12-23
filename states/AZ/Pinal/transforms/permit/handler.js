const months = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const suffixes = {
  AVE: 'Ave', BLVD: 'Blvd', CIR: 'Cir', CT: 'Ct', DR: 'Dr', HWY: 'Hwy', LN: 'Ln',
  LOOP: 'Loop', PASS: 'Pass', PKWY: 'Pkwy', PL: 'Pl', RD: 'Rd', ST: 'St', TRAIL: 'Trl',
  TRL: 'Trl', WAY: 'Way',
}

function situs(r) {
  if (!/^[1-9]\d*[A-Z]?$/.test(r.L) || !r.N || !r.Q || r.R !== 'AZ' || !/^8[56]\d{3}$/.test(r.S))
    return null
  let name = r.N.toUpperCase().replace(/\s+/g, ' ')
  const unit = r.P || null
  const secondary = / (?:SPC|SPACE|SUITE|UNITS?) (\S+)$/.exec(name)
  if (secondary) {
    if (secondary[1] !== unit) return null
    name = name.slice(0, secondary.index)
  }
  if (/\b(?:CARPORT|CANOPY|APT|BLDG|UNIT|SPC|SPACE|SUITE|UNKNOWN|TBD|[NS][EW]?|[EW])\b|#/.test(name))
    return null
  let code = r.O
  const embedded = / (AVE|RD|WAY|LN)$/.exec(name)
  if (!code && embedded) {
    code = embedded[1]
    name = name.slice(0, embedded.index)
  }
  if ((code && !suffixes[code]) || (r.M && !/^(?:[NS][EW]?|[EW])$/.test(r.M))) return null
  return {
    county_name: 'Pinal', country_code: 'US', state_code: 'AZ',
    street_number: r.L, street_pre_directional_text: r.M || null,
    street_name: name, street_suffix_type: suffixes[code] || null,
    street_post_directional_text: null, unit_identifier: unit, city_name: r.Q.toUpperCase(),
    postal_code: r.S, plus_four_postal_code: null, route_number: null,
  }
}

function kind(type, section) {
  if (type === 'Building/SOLAR/SOLAR/NEW') return 'Solar'
  if (type.endsWith('/POOL-SPA')) return 'PoolSpaInstallation'
  if (type === 'Building/DEMO/DEMO/NEW') return 'Demolition'
  if (/^Building\/INSTALL\/(MH\/MH|PM\/PM)$/.test(type)) return 'MobileHomeRV'
  if (/^(101|102|103) - /.test(section)) return 'ResidentialConstruction'
  if (type.endsWith('/RES/ADDITIONS')) return 'BuildingAddition'
  if (type.includes('/COMM/')) return 'CommercialConstruction'
  // MPE does not distinguish mechanical, plumbing and electrical work.
  return 'GeneralBuilding'
}

function matchesDate(raw, date) {
  if (!raw) return date === null
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  return m && date === m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') &&
    new Date(date).toISOString().slice(0, 10) === date
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'permit') throw Error('Expected one assembled Pinal permit')
  const { request, provenance: origin } = caps[0]
  const doc = input.capture_documents?.permit
  if (!doc) throw Error('Use --embed-captures')
  const { row, issued, final, fields: r, section } = JSON.parse(await readCapture('permit'))
  const month = issued?.slice(0, 7)
  const path = /^https:\/\/www\.pinal\.gov\/DocumentCenter\/View\/\d+\/-?([A-Za-z]+)-Pe(?:r)?mit-Excel(?:-File)?$/.exec(request.url)
  if (!path || path[1] !== months[Number(month?.slice(5)) - 1] || request.method !== 'GET' ||
      origin?.source_id !== 'monthly_reports' || origin.original_name !== 'permits-' + month ||
      origin.member !== 'xl/worksheets/sheet1.xml' || origin.row !== row ||
      origin.original_request?.url !== request.url || origin.original_request.method !== 'GET' ||
      input.captures.request_identifier !== issued + '-' + r.A ||
      !/^[A-Z]+\d{2}-\d+$/.test(r.A) || !r.G?.startsWith('Building/') ||
      !matchesDate(r.C, issued) || !matchesDate(r.D, final) || (final && final < issued))
    return reject('CONFLICTING_PERMIT_EVIDENCE')
  if (!/^(?:\d{8}|\d{3}-\d{2}-\d{3})[A-Z0-9]$/i.test(r.T))
    return reject('INVALID_PARCEL_IDENTIFIER')
  const address = situs(r)
  if (!address) return reject('INVALID_OR_AMBIGUOUS_PERMIT_SITE')
  const action = {NEW: 'New', ALTERATION: 'Alteration', ADDITION: 'Addition', REPAIR: 'Repair', REMOVE: 'Remove'}
  // Final Date belongs to the permit. It does not establish when work finished.
  // Actual Valuation is not a fee. Keep it in the source extract only.
  const improvement = {
    permit_number: r.A, permit_issue_date: issued, permit_close_date: final,
    improvement_status: final ? null : 'Permitted', improvement_type: kind(r.G, section),
    improvement_action: action[r.AH.toUpperCase()] || null, completion_date: null, contractor_type: null,
  }
  const link = (type, from, to) => writeRelationship({ name: 'relationship_' + type, type, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await writeJson('normalized_address', address)
  await writeJson('parcel', { parcel_identifier: r.T.replace(/-/g, '').toUpperCase() })
  await writeJson('property_improvement', improvement)
  for (const entity of ['normalized_address', 'parcel', 'property_improvement'])
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
}
