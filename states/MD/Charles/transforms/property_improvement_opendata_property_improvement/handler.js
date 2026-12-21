const url = 'https://opendata.maryland.gov/resource/bjy7-trsw.json'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function day(s) {
  if (typeof s !== 'string' || !s.endsWith('T00:00:00.000'))
    throw Error('Unexpected permit timestamp')
  return date(s.slice(0, -13))
}
function number(value) {
  if (typeof value !== 'string' || !/^(?:RESD|MIR|MIC|COMM|SOLA|SIGN|POOL|DEMO)-\d{6}$/.test(value))
    throw Error('Malformed building permit number')
  return value
}
function query(id, issued) {
  return {
    county: ['CHAR'],
    full_jurisdiction: ['Charles'],
    permit_no: [number(id)],
    permit_issue_date: [date(issued) + 'T00:00:00.000'],
  }
}
function permit(rows, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0]
  const issued = day(r.permit_issue_date)
  const expected = query(r.permit_no, issued)
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v)) ||
    r.county !== 'CHAR' ||
    r.full_jurisdiction !== 'Charles' ||
    r.permit_issue_year !== issued.slice(0, 4) ||
    +r.permit_issue_month !== +issued.slice(5, 7) ||
    (r.acctid &&
      r.acctid !== 'NO ID' &&
      (typeof r.acctid !== 'string' || !/^09\d{8}$/.test(r.acctid) || /^090+$/.test(r.acctid))) ||
    !['AAR', 'NEW'].includes(r.permit_type) ||
    !['Residential', 'Nonresidential'].includes(r.permit_class)
  )
    throw invalidSourceRecord;
  return r
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
const placeholders =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NOT ASSIGNED|NOT AVAILABLE|NO STREET|NO SITUS|NOT APPLICABLE|TBA|UNADDRESSED|NULL|N\/A|NO ADDRESS|UNAVAILABLE|P\.? ?O\.? BOX|VACANT|TEMPORARY|PENDING|UNDETERMINED|TO BE DETERMINED|NO NAME|UNDEFINED|NA|UNK)\b/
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
    street.split(' ').some((w) => direction.test(w)) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    (zip !== null && !/^20[67]\d\d$/.test(zip)) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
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
    county_name: 'Charles',
    state_code: 'MD',
    country_code: 'US',
  }
}

const utilityKeys = [
  'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type',
  'plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity',
  'electrical_wiring_type hvac_condensing_unit_present',
  'electrical_wiring_type_other_description solar_panel_type',
  'solar_panel_type_other_description smart_home_features',
  'smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
].join(' ')

// Charles uses a blank secondary-address column or an explicit suite.
// A single space can also introduce a subdivision. Do not fold that into the city.
function site(line) {
  if (typeof line !== 'string') throw Error('Missing permit site')
  const parts =
    /^(.+?)(?: {2,}| \((?:SUITE|UNIT|STE|APT) #?([A-Z0-9-]+)\) )([A-Z][A-Z '-]+?) MD(?: (\d{5})(?:-(\d{4}))?)?$/.exec(
      line.trim().toUpperCase(),
    )
  if (!parts || / {2,}/.test(parts[3])) throw Error('Ambiguous or incomplete permit site')
  const [, road, unit, city, zip, plus] = parts
  const words = clean(road).split(' ')
  const number = words.shift()
  const pre = direction.test(words[0]) ? words.shift() : ''
  const post = direction.test(words[words.length - 1]) ? words.pop() : ''
  const type = words.pop()
  const street = words.join(' ')
  if (!type || /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|BLOCK|AND|MD)\b/.test(street + ' ' + city))
    throw invalidSourceRecord;
  return address(number, pre, street, type, post, unit, clean(city), zip || null, plus)
}
function classify(r) {
  const work = clean(r.desc_work)
  if (r.permit_no.startsWith('DEMO-')) return ['Demolition', 'Remove']
  if (r.permit_no.startsWith('POOL-') && /\b(?:INSTALL|INSTALLATION|NEW|CONSTRUCT)\b/.test(work))
    return ['PoolSpaInstallation', 'New']
  if (r.permit_no.startsWith('SOLA-') || /\bSOLAR (?:PANELS?|PV|ARRAY|SYSTEM)\b/.test(work))
    return ['Solar', /^INSTALL(?:ATION)?\b/.test(work) ? 'New' : null]
  if (/\b(?:PIER|BOAT LIFT|BULKHEAD|DOCK)\b/.test(work)) return ['DockAndShore', null]
  if (r.permit_type === 'NEW')
    return [
      r.permit_class === 'Residential'
        ? 'ResidentialConstruction'
        : r.building_use === 'COMMERCIAL'
          ? 'CommercialConstruction'
          : 'GeneralBuilding',
      'New',
    ]
  if (/\bADDITIONS?\b/.test(work)) return ['BuildingAddition', 'Addition']
  if (/^(?:CONSTRUCT|BUILD)\b.*\b(?:DECK|PATIO)\b/.test(work)) return ['GeneralBuilding', 'New']
  const action = /^REPLACE\b/.test(work)
    ? 'Replacement'
    : /^REPAIR\b/.test(work)
      ? 'Repair'
      : /\b(?:ALTERATIONS?|RENOVATE|CONVERT|TENANT IMPROVEMENT|DEMO(?:LISH)? .+ ROOM)\b/.test(work)
        ? 'Alteration'
        : null
  return ['GeneralBuilding', action]
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.url !== url ||
    request.method !== 'GET'
  )
    throw invalidSourceRecord;
  const r = permit(JSON.parse(await readCapture('permit')), request.multiValueQueryString)
  if (input.captures.request_identifier !== r.permit_no)
    throw invalidSourceRecord;
  const addr = site(r.site_address)
  const issued = day(r.permit_issue_date),
    completion = r.use_occupancy_date ? day(r.use_occupancy_date) : null
  if (
    issued > new Date().toISOString().slice(0, 10) ||
    (completion &&
      (completion < issued ||
        completion > new Date().toISOString().slice(0, 10) ||
        +r.ou_issue_year !== +completion.slice(0, 4) ||
        +r.ou_issue_month !== +completion.slice(5, 7)))
  )
    throw invalidSourceRecord;
  if (completion && ['Cancelled', 'Canceled', 'Expired'].includes(r.permit_status))
    throw Error('Conflicting permit completion and status')
  const [improvement_type, improvement_action] = classify(r)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + type })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', addr)
  await emit('property_improvement', {
    permit_number: r.permit_no,
    permit_issue_date: issued,
    improvement_type,
    improvement_action,
    improvement_status:
      completion || r.permit_status === 'Complete'
        ? 'Completed'
        : ['Issued', 'Active'].includes(r.permit_status)
          ? 'Permitted'
          : ['Canceled', 'Cancelled'].includes(r.permit_status)
            ? 'Cancelled'
            : null,
    contractor_type: null,
    completion_date: completion,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: [
      'Maryland SBPRS',
      r.permit_no,
      r.permit_status,
      r.permit_type,
      r.permit_class,
      r.building_use,
      r.desc_work,
    ]
      .filter(Boolean)
      .join(' - '),
    original_url: input.captures.sourceUrl.replaceAll('+', '%20'),
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The publisher defines private water as a well and private sewer as septic.
  const utility = Object.fromEntries(utilityKeys.split(' ').map((k) => [k, null]))
  if (r.water_service === 'Public' || r.water_service === 'Private')
    utility.water_source_type = r.water_service === 'Public' ? 'Public' : 'Well'
  if (r.sewer_service === 'Public' || r.sewer_service === 'Private')
    utility.sewer_type = r.sewer_service === 'Public' ? 'Public' : 'Septic'
  if (utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
  }
  if (r.acctid && r.acctid !== 'NO ID') {
    await emit('parcel', { parcel_identifier: r.acctid })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    const property = {
      parcel_identifier: r.acctid,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    if (
      r.permit_class === 'Residential' &&
      /^(?:RESIDENTIAL|SINGLE-FAMILY|MULTI-FAMILY)/.test(r.building_use)
    )
      property.property_usage_type = 'Residential'
    if (r.building_use === 'COMMERCIAL') property.property_usage_type = 'Commercial'
    await emit('property', property)
    await link('property_has_property_improvement', 'property', 'property_improvement')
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
