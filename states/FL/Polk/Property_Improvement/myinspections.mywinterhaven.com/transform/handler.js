import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('permit'))
  const request = input.captures.captures.find(c => c.name === 'permit').request
  const value = field => $('[id$="lbl' + field + 'Value"]').text().trim()
  if ($('[id$="UxPermitId"]').length !== 1 || $('[id$="lblPermitNumberValue"]').length !== 1 ||
      !/^\d+$/.test(request.multiValueQueryString.id[0]) || request.multiValueQueryString.id.length !== 1 ||
      $('[id$="UxPermitId"]').attr('value') !== request.multiValueQueryString.id[0] || !value('PermitNumber')) {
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
  const date = /^(?:Permit )?Completed on (\d\d)\/(\d\d)\/(\d{4})$/i.exec(status)
  const permit = {
    permit_number: value('PermitNumber'),
    improvement_type: types[value('PermitType')] || null,
    improvement_status: /^(?:Permit )?Completed(?: on |$)/i.test(status) ? 'Completed' : /^(?:Permit )?Issued(?: on |$)/i.test(status) ? 'Permitted' : null,
    completion_date: date ? [date[3], date[1], date[2]].join('-') : null,
    contractor_type: null,
  }
  if (permit.completion_date && new Date(permit.completion_date).toISOString().slice(0,10) !== permit.completion_date)
    throw Error('Invalid completion date')
  const work = value('Description')
  if (!/\b(?:no|not)\b/i.test(work) && /\bre[ -]?roof\b|\breplac(?:e|ement)\b/i.test(work)) permit.improvement_action = 'Replacement'
  else if (/^repair\b/i.test(work)) permit.improvement_action = 'Repair'
  // PermitAmount is "Total Charges". Estimated Improvement Value is separate.
  const fee = value('PermitAmount')
  if (/^\$[\d,]+\.\d\d$/.test(fee)) permit.fee = Number(fee.replace(/[$,]/g, ''))
  const lines = $('[id$="lblAddressValue"]').html()?.split(/<br\s*\/?>/i) || []
  const clean = line => cheerio.load(line || '').text().trim()
  if (lines.length < 2 || lines.length > 3 || $('[id$="lblAddressValue"]').length !== 1)
    throw Error('Ambiguous permit site')
  const site = address(lines.slice(0,-1).map(clean).join(' '), clean(lines.at(-1)))
  if (!site.street_name) throw Error('No usable permit site address')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('address', site)
  await writeJson('property_improvement', permit)
  await writeJson('source_http_request', request)
  await link('property_improvement_has_address', 'property_improvement', 'address')
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  // Short municipal references do not identify a unique county parcel.
  const id = value('ParcelId').replace(/[ -]/g,'')
  if (/^\d{18}$/.test(id) && !/^0+$/.test(id)) {
    await writeJson('parcel', { parcel_identifier: id })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
}
// Each handler is shipped alone. Preserve street directionals and explicit unit identifiers.
function address(line, cityZip) {
  const city = /^([A-Z][A-Z .'-]*?)[ ,]+(?:FL|FLORIDA)[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.trim().toUpperCase())
  let street = line.toUpperCase().trim().replace(/\s+/g, ' ').replace(/\.(?= |$)/g, '')
  const unit = /[ ,]+(?:(?:APT|APARTMENT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)(?:\s+#?\s*|#|(?=\d))|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  if (unit) street = street.slice(0, unit.index)
  if (!city || !/^3[2-4]\d{3}$/.test(city[2]) || !/^\d+[A-Z]?(?:-\d+)? [A-Z\d '&-]+$/.test(street) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|UNAVAILABLE|TBD|VACANT|UNNAMED|ADDRESS|APT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)\b/.test(street) ||
      /^(?:NULL|NONE|UNKNOWN|TBD|UNAVAILABLE)$/.test(city[1])) throw Error('Missing or ambiguous Polk property address')
  const parts = street.split(' ')
  const number = parts.shift()
  const directions = {N:'N',S:'S',E:'E',W:'W',NE:'NE',NW:'NW',SE:'SE',SW:'SW',NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W'}
  const suffixes = {
    STREET:'St', AVENUE:'Ave', BOULEVARD:'Blvd', CIRCLE:'Cir', COURT:'Ct', DRIVE:'Dr', HIGHWAY:'Hwy',
    LANE:'Ln', PARKWAY:'Pkwy', PLACE:'Pl', ROAD:'Rd', TERRACE:'Ter', TRAIL:'Trl', WAY:'Way', LOOP:'Loop',
    CROSSING:'Xing', POINT:'Pt', RIDGE:'Rdg', SQUARE:'Sq', COVE:'Cv', PASS:'Pass', RUN:'Run', PATH:'Path',
    WALK:'Walk', BEND:'Bnd', TRACE:'Trce', EXPRESSWAY:'Expy', PLAZA:'Plz', GARDENS:'Gdns', GROVE:'Grv'
  }
  for (const code of Object.values(suffixes)) suffixes[code.toUpperCase()] = code
  const post = parts.length > 2 && directions[parts.at(-1)] ? directions[parts.pop()] : null
  const suffix = parts.length > 1 && suffixes[parts.at(-1)] ? suffixes[parts.pop()] : null
  const pre = parts.length > 1 && directions[parts[0]] ? directions[parts.shift()] : null
  const name = parts.join(' ')
  if (!parseInt(number,10) || !/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      /\b(?:RD|ST|LN|DR|AVE|CT|BLVD|ROAD|DRIVE|STREET) \d+[A-Z]?$/.test(name) && !/^(?:STATE|COUNTY|US) /.test(name))
    throw Error('Incomplete or ambiguous street or unit')
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix, unit_identifier: unit?.[1] || null, route_number: null,
  }
}
