const url =
  'https://bcgisdata.baltimorecountymd.gov/arcgis/rest/services/DevelopmentManagement/ActiveDevelopment/MapServer/5/query'

function day(timestamp) {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > Date.now())
    throw Error('Invalid electrical permit timestamp')
  return new Date(timestamp).toISOString().slice(0, 10)
}

function selector(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    typeof row.PERMITNO !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.PERMITNO)
  )
    throw Error('Invalid electrical permit identity')
  day(row.ISSDATE)
  if (row.ISSDATE % 1000) throw Error('Expected second-resolution issue date')
  return {
    request_identifier: String(row.OBJECTID),
    permit_number: row.PERMITNO,
    issue_timestamp: row.ISSDATE,
  }
}

function query(row) {
  selector(row)
  return {
    f: ['json'],
    where: [
      'OBJECTID=' +
        row.OBJECTID +
        " AND PERMITNO='" +
        row.PERMITNO +
        "' AND ISSDATE = TIMESTAMP '" +
        new Date(row.ISSDATE).toISOString().slice(0, 19).replace('T', ' ') +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
  }
}

function record(data, q) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected a single Baltimore County electrical permit')
  const row = data.features[0].attributes
  const expected = query(row)
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    !/^(RESIDENTIAL|COMMERCIAL) ELECTRICAL$/.test(row.DESCRIPTION_TYPE)
  )
    throw Error('Conflicting permit or permit type')
  return row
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
    street.split(' ').some((w) => direction.test(w)) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
    !/^21[012]\d\d$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw Error('Incomplete or ambiguous Baltimore property address')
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
    county_name: 'Baltimore',
    state_code: 'MD',
    country_code: 'US',
  }
}

function site(row) {
  const parts = clean(row.P_ADDRESS).split(/ *, */)
  if (parts.length !== 1 && (parts.length !== 4 || parts[2] !== 'MD'))
    throw Error('Ambiguous permit address or state')
  const city = parts[1] || null
  const zip = parts[3] || clean(row.ZIP)
  if (
    (parts.length === 4 && !city) ||
    (clean(row.ZIP) && clean(row.ZIP) !== zip) ||
    /\b(?:UNIT|SUITE|APT|STE)\b/.test(city)
  )
    throw Error('Conflicting or incomplete permit locality')
  const match = /^(\d+[A-Z]?) (.+?)(?: (?:UNIT |SUITE |STE |APT |# *)([A-Z0-9-]+))?$/.exec(parts[0])
  if (!match || match[1] !== clean(row.P_ST_NO)) throw Error('Conflicting permit number on street')
  const words = match[2].split(' ')
  const pre = direction.test(words[0]) ? words.shift() : ''
  const post = direction.test(words.at(-1)) ? words.pop() : ''
  const type = words.pop()
  const street = words.join(' ')
  if (!type || street !== clean(row.P_ST_NAME) || /\b(?:UNIT|APT|STE|SUITE)\b/.test(street))
    throw Error('Ambiguous permit street or unit')
  return address(match[1], pre, street, type, post, match[3], city, zip, '')
}

function action(row) {
  const work = clean(row.DESC_WORK)
  // A temporary removal and reinstallation is not a new installation.
  if (/\b(?:RE-?INSTALL\w*|NOT REPLACING|NO (?:CHANGE|UPGRADE)S?)\b/.test(work)) return null
  if (/\bREPLAC(?:E|ING|EMENT)\b/.test(work)) return 'Replacement'
  if (/\b(?:SERVICE UPGRADE|TENANT FIT[ -]?OUT)\b/.test(work)) return 'Alteration'
  if (/^INSTALL\b.*\bSOLAR PANELS?\b/.test(work)) return 'Addition'
  return null
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.url !== url ||
    request.method !== 'GET'
  )
    throw Error('Expected a county GIS electrical permit capture')
  const row = record(JSON.parse(await readCapture('permit')), request.multiValueQueryString)
  if (input.captures.request_identifier !== String(row.OBJECTID))
    throw Error('Changed permit identifier')
  if (row.APPL_DATE != null && row.APPL_DATE > row.ISSDATE)
    throw Error('Application follows permit issue date')
  const status = { ISSUED: 'Permitted', COMPLETE: 'Completed', CANCEL: 'Cancelled' }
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
  await emit('normalized_address', site(row))
  await emit('property_improvement', {
    permit_number: row.PERMITNO,
    application_received_date: row.APPL_DATE != null ? day(row.APPL_DATE) : undefined,
    permit_issue_date: day(row.ISSDATE),
    improvement_type: 'Electrical',
    improvement_action: action(row),
    improvement_status: Object.hasOwn(status, row.STATUS) ? status[row.STATUS] : null,
    contractor_type: null,
    completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: ['Baltimore County', row.DESCRIPTION_TYPE, row.PERMITNO].join(' - '),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll('+', '%20'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
}
