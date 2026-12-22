const url = 'https://opendata.maryland.gov/resource/bjy7-trsw.json'
const jurisdiction = { county: ['HOWA'], full_jurisdiction: ['Howard'] }
const projection = [
  'county',
  'full_jurisdiction',
  'permit_no',
  'permit_issue_date',
  'permit_issue_year',
  'permit_issue_month',
  'acctid',
  'site_address',
  'permit_type',
  'permit_class',
  'building_use',
  'desc_work',
  'permit_status',
  'use_occupancy_date',
  'ou_issue_year',
  'ou_issue_month',
  'water_service',
  'sewer_service',
].join(',')
function date(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function day(timestamp) {
  if (typeof timestamp !== 'string' || !timestamp.endsWith('T00:00:00.000')) return null
  const value = timestamp.slice(0, -13)
  return date(value) ? value : null
}
const valid = (id) => typeof id === 'string' && /^B[0-9]{8}$/.test(id)
function query(id, issued) {
  return {
    ...jurisdiction,
    permit_no: [id],
    permit_issue_date: [issued + 'T00:00:00.000'],
    $select: [projection],
  }
}
function matches(row, id, issued) {
  return (
    valid(id) &&
    date(issued) &&
    row?.permit_no === id &&
    row.county === 'HOWA' &&
    row.full_jurisdiction === 'Howard' &&
    day(row.permit_issue_date) === issued &&
    row.permit_issue_year === issued.slice(0, 4) &&
    Number(row.permit_issue_month) === Number(issued.slice(5, 7))
  )
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
const placeholders =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NOT ASSIGNED|NULL|N\/A|NO ADDRESS|UNAVAILABLE|P\.? ?O\.? BOX|VACANT|TEMPORARY|PENDING|UNDETERMINED|TO BE DETERMINED|NO NAME|UNDEFINED|NA|UNK)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
const longTypes = {
  ROAD: 'RD',
  AVENUE: 'AVE',
  DRIVE: 'DR',
  CIRCLE: 'CIR',
  TERRACE: 'TER',
  LANE: 'LN',
  STREET: 'ST',
  BOULEVARD: 'BLVD',
  COURT: 'CT',
  HIGHWAY: 'HWY',
  PLACE: 'PL',
  PARKWAY: 'PKWY',
  SQUARE: 'SQ',
  TRAIL: 'TRL',
  CROSSING: 'XING',
}

function address(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === (longTypes[type] || type))
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|LOT|BLOCK|AND|ADDRESS|UNADDRESSED|UNNAMED|NOT AVAILABLE|NOT APPLICABLE)\b/.test(
      street,
    ) ||
    street.split(' ').some((word) => direction.test(word)) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
    (zip && !/^\d{5}$/.test(zip)) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    return null
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Howard',
    state_code: 'MD',
    country_code: 'US',
  }
}
function sameQuery(actual, expected) {
  return (
    actual &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, value]) => JSON.stringify(actual[key]) === JSON.stringify(value),
    )
  )
}
const utilityKeys = [
  'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type',
  'plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity',
  'electrical_wiring_type hvac_condensing_unit_present',
  'electrical_wiring_type_other_description solar_panel_type',
  'solar_panel_type_other_description smart_home_features',
  'smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
].join(' ')

export async function handler({
  input,
  readCapture,
  writeJson,
  writeRelationship,
  block,
  reject,
  skip,
}) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  const capture = archive.captures[0],
    request = capture?.request
  if (
    archive.captures.length !== 1 ||
    capture?.name !== 'permit' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    !input.capture_documents?.permit
  )
    return reject('INVALID_CAPTURE_PROVENANCE')
  const parameters = request.multiValueQueryString
  if (
    !parameters ||
    Object.values(parameters).some(
      (values) => !Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string',
    )
  )
    return reject('INVALID_QUERY')
  const source =
    url +
    '?' +
    Object.entries(parameters)
      .map(([key, values]) => encodeURIComponent(key) + '=' + encodeURIComponent(values[0]))
      .join('&')
  if (archive.sourceUrl !== source) return reject('SOURCE_URL_CONFLICT')
  const raw = await readCapture('permit')
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return reject('MALFORMED_SOURCE_JSON')
  }
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) return reject('EXPECTED_ONE_RECORD')
  const row = rows[0],
    q = request.multiValueQueryString

  const id = archive.request_identifier,
    issued = day(row.permit_issue_date)
  if (!matches(row, id, issued) || !sameQuery(q, query(id, issued)))
    return reject('PERMIT_ID_OR_ISSUE_CONFLICT')
  const allowed = new Set(projection.split(','))
  if (
    Object.entries(row).some(
      ([key, value]) => !allowed.has(key) || (value != null && typeof value !== 'string'),
    )
  )
    return reject('INVALID_PERMIT_FIELD')
  const apn = row.acctid
  if (
    apn != null &&
    apn !== '' &&
    apn !== 'NO ID' &&
    (typeof apn !== 'string' || !/^14\d{8}$/.test(apn) || /000000$/.test(apn))
  )
    return reject('INVALID_PERMIT_ACCOUNT')
  if (
    !['NEW', 'AAR'].includes(row.permit_type) ||
    !['Residential', 'Nonresidential'].includes(row.permit_class)
  )
    return reject('INVALID_PERMIT_CLASS')
  const completion = day(row.use_occupancy_date)
  const today = new Date().toISOString().slice(0, 10)
  const canceled = ['Canceled', 'Cancelled'].includes(row.permit_status)
  if (
    issued > today ||
    (row.use_occupancy_date && !completion) ||
    (completion &&
      (completion < issued ||
        completion > today ||
        canceled ||
        row.permit_status === 'Expired' ||
        +row.ou_issue_year !== +completion.slice(0, 4) ||
        +row.ou_issue_month !== +completion.slice(5, 7))) ||
    (!completion && (+row.ou_issue_year || +row.ou_issue_month))
  )
    return reject('INCONSISTENT_PERMIT_DATES')
  // Howard publishes a street line only. No city, ZIP or unit lookup.
  if (typeof row.site_address !== 'string') return reject('MISSING_PERMIT_SITE')
  const line = clean(row.site_address)
  const unit = / (?:#\s*|(?:SUITE|UNIT|STE|APT) #?)([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const pre = direction.test(words[0]) ? words.shift() : ''
  const post = direction.test(words[words.length - 1]) ? words.pop() : ''
  const type = words.pop()
  const site = address(number, pre, words.join(' '), type, post, unit?.[1], null, null, null)
  if (!site) return reject('AMBIGUOUS_PERMIT_SITE')
  const work = clean(row.desc_work)
  const isNew = row.permit_type === 'NEW'
  const solar = /\b(?:SOLAR (?:PANELS?|PV|ARRAY|SYSTEM)|PV SYSTEM)\b/.test(work)
  const kind = solar
    ? 'Solar'
    : isNew && row.permit_class === 'Residential'
      ? 'ResidentialConstruction'
      : isNew && row.building_use === 'COMMERCIAL'
        ? 'CommercialConstruction'
        : 'GeneralBuilding'
  const actions = [
    [/\b(?:INSTALL|CONSTRUCT|BUILD)\b.*\b(?:DECK|PORCH|PATIO)\b/, 'New'],
    [/\b(?:REPAIR|REPAIRS)\b/, 'Repair'],
    [/\b(?:REPLACE|REPLACEMENT)\b/, 'Replacement'],
    [/\bADDITIONS?\b/, 'Addition'],
    [/\b(?:ALTERATIONS?|RENOVATIONS?|RENOVATE)\b/, 'Alteration'],
  ].filter(([expression]) => expression.test(work))
  const action = isNew ? 'New' : actions.length === 1 ? actions[0][1] : null

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)

  await emit('property_improvement', {
    permit_number: id,
    permit_issue_date: issued,
    improvement_type: kind,
    improvement_action: action,
    improvement_status:
      completion || row.permit_status === 'Complete'
        ? 'Completed'
        : canceled
          ? 'Cancelled'
          : ['Issued', 'Active'].includes(row.permit_status)
            ? 'Permitted'
            : null,
    contractor_type: null,
    completion_date: completion,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: 'Maryland SBPRS ' + id,
    document_type: 'BuildingPermit',
    original_url: archive.sourceUrl,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const utility = Object.fromEntries(utilityKeys.split(' ').map((k) => [k, null]))
  if (['Public', 'Private'].includes(row.water_service))
    utility.water_source_type = row.water_service === 'Public' ? 'Public' : 'Well'
  if (['Public', 'Private'].includes(row.sewer_service))
    utility.sewer_type = row.sewer_service === 'Public' ? 'Public' : 'Septic'
  if (utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
  }
  if (apn && apn !== 'NO ID') {
    await emit('parcel', { parcel_identifier: apn })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await emit('property', {
      parcel_identifier: apn,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
}
