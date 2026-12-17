import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('permit'))
  const request = input.captures.captures.find(c => c.name === 'permit').request
  const value = field => $('[id$="lbl' + field + 'Value"]').text().trim()
  if ($('[id$="UxPermitId"]').attr('value') !== request.multiValueQueryString.id[0] || !value('PermitNumber')) {
    throw Error('Mismatched Winter Haven permit')
  }
  const types = {
    'Roofing': 'Roofing', 'Electrical Permit': 'Electrical', 'Electrical Commerical': 'Electrical',
    'Pool': 'PoolSpaInstallation', 'Mechanical': 'MechanicalHVAC', 'Mechanical Commerical': 'MechanicalHVAC',
    'Plumbing Permit': 'Plumbing', 'Plumbing Commerical': 'Plumbing', 'Single Family': 'ResidentialConstruction',
    'Demo Structure': 'Demolition', 'Demo Selective': 'Demolition', 'Mobile Home': 'MobileHomeRV',
    'Docks': 'DockAndShore', 'Commercial': 'CommercialConstruction', 'Fire Alarm/Sprinkler/Hood': 'FireProtectionSystem',
  }
  const status = value('Status')
  const date = /Completed on (\d\d)\/(\d\d)\/(\d{4})/i.exec(status)
  const permit = {
    permit_number: value('PermitNumber'),
    improvement_type: types[value('PermitType')] || null,
    improvement_status: /completed/i.test(status) ? 'Completed' : /issued/i.test(status) ? 'Permitted' : null,
    completion_date: date ? [date[3], date[1], date[2]].join('-') : null,
    contractor_type: null,
  }
  const work = value('Description')
  if (/\bre[ -]?roof\b|\breplac(?:e|ement)\b/i.test(work)) permit.improvement_action = 'Replacement'
  else if (/\brepair\b/i.test(work)) permit.improvement_action = 'Repair'
  // PermitAmount is "Total Charges". Estimated Improvement Value is separate.
  const fee = value('PermitAmount')
  if (/^\$[\d,]+\.\d\d$/.test(fee)) permit.fee = Number(fee.replace(/[$,]/g, ''))
  const lines = $('[id$="lblAddressValue"]').html()?.split(/<br\s*\/?>/i) || []
  const clean = line => cheerio.load(line || '').text().trim()
  const site = address(clean(lines[0]), clean(lines.at(-1)))
  if (!site.street_name) throw Error('No usable permit site address')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('address', site)
  await writeJson('property_improvement', permit)
  await writeJson('source_http_request', request)
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  // Keep the municipal identifier exactly as printed. Older permits can have shorter references.
  if (value('ParcelId')) {
    await writeJson('parcel', { parcel_identifier: value('ParcelId') })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
}
function address(line, cityZip) {
  const city = /^(.+?)[ ,]+FL[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.toUpperCase())
  const parts = line.trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = ['St', 'Ave', 'Blvd', 'Cir', 'Ct', 'Dr', 'Hwy', 'Ln', 'Pkwy', 'Pl', 'Rd', 'Ter', 'Trl', 'Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city?.[1] || null, postal_code: city?.[2] || null, plus_four_postal_code: city?.[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: parts.some(p => direction.test(p)) ? null : parts.join(' ') || null,
    street_suffix_type: suffix || null, unit_identifier: null, route_number: null,
  }
}
