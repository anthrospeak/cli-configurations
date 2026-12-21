const url =
  'https://baltegis.baltimorecity.gov/mapping/rest/services/Housing/DHCD_Open_Baltimore_Datasets/FeatureServer/3/query'
const oid = 'OBJECTID'

// Case types with construction or trade permits. Exclude occupancy and zoning cases.
const scope = /^(?:(?:COM|MEC|PLM|ELE|DEM)\d{4}-\d+|(?:BCCM|BRCM)-\d{2}-\d+)$/
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function issued(timestamp) {
  if (!Number.isSafeInteger(timestamp) || timestamp > Date.now())
    throw invalidSourceRecord;
  // Baltimore local midnight appears as 04:00 or 05:00 UTC.
  const local = new Date(timestamp - 4 * 3600000)
  if (local.getUTCHours() > 1 || timestamp % 3600000 !== 0) throw Error('Unexpected issue time')
  return day(local.toISOString().slice(0, 10))
}
function records(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.objectIdFieldName !== oid ||
    !Array.isArray(data.features)
  )
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function selector(r) {
  if (
    !Number.isSafeInteger(r[oid]) ||
    r[oid] < 1 ||
    typeof r.CaseNumber !== 'string' ||
    !scope.test(r.CaseNumber)
  )
    throw Error('Invalid building permit identity')
  return {
    request_identifier: r.CaseNumber,
    object_id: String(r[oid]),
    issued: issued(r.IssuedDate),
  }
}
function query(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,request_identifier' ||
    typeof row.request_identifier !== 'string' ||
    !scope.test(row.request_identifier) ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id)
  )
    throw invalidSourceRecord;
  const where =
    oid +
    ' = ' +
    row.object_id +
    " AND CaseNumber = '" +
    row.request_identifier +
    "' AND IssuedDate = DATE '" +
    day(row.issued) +
    "'"
  return { where: [where], outFields: ['*'], returnGeometry: ['true'], f: ['json'] }
}
function permit(data, q) {
  const rows = records(data)
  if (rows.length !== 1) throw invalidSourceRecord;
  const a = rows[0]
  const expected = query(selector(a))
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
  )
    throw Error('Conflicting permit identity or date')
  const block = a.prc_block_no,
    lot = a.prc_lot
  if (
    typeof a.BLOCKLOT !== 'string' ||
    !/^\d{4}[A-Z0-9 ][A-Z0-9]{3}$/.test(a.BLOCKLOT) ||
    typeof block !== 'string' ||
    typeof lot !== 'string' ||
    block.trim().padEnd(5, ' ') + lot.trim() !== a.BLOCKLOT ||
    /^0+ 000$/.test(a.BLOCKLOT)
  )
    throw invalidSourceRecord;
  if (
    a.ExpirationDate != null &&
    (!Number.isFinite(a.ExpirationDate) || a.ExpirationDate < a.IssuedDate)
  )
    throw Error('Conflicting expiration')
  return a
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

function address(number, pre, street, type, post, unit) {
  const suffix = suffixes.find((s) => s.toUpperCase() === (longTypes[type] || type))
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    street.split(' ').some((w) => direction.test(w)) ||
    placeholders.test([street, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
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
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Baltimore city',
    state_code: 'MD',
    country_code: 'US',
  }
}

function site(a) {
  const line = clean(a.Address)
  const words = line.split(' ')
  const number = words.shift()
  const index = words.findIndex((w) => /^(?:#.*|UNIT|SUITE|STE|APT)$/.test(w))
  const unit =
    index < 0
      ? ''
      : words
          .splice(index)
          .join(' ')
          .replace(/^(?:# *|(?:UNIT|SUITE|STE|APT) +#?)/, '')
  if (index >= 0 && (!unit || /\b(?:UNIT|SUITE|STE|APT)\b/.test(unit)))
    throw invalidSourceRecord;
  const text = clean(a.Description)
  for (const match of text.matchAll(
    /\b(?:APT|APARTMENT|SUITE|STE|UNIT) +#?([A-Z]*\d+[A-Z0-9-]*|[A-Z])\b/g,
  )) {
    if (match[1] !== unit) throw invalidSourceRecord;
  }
  const pre = direction.test(words[0]) ? words.shift() : ''
  const post = direction.test(words.at(-1)) ? words.pop() : ''
  const type = words.pop()
  if (/^\d+-\d+/.test(number)) throw Error('Ambiguous house number range')
  if (!type || /\b(?:AND|LOT|BLOCK|BLDG|REAR|AKA)\b/.test(words.join(' ')))
    throw invalidSourceRecord;
  return address(number, pre, words.join(' '), type, post, unit)
}
function work(a) {
  const t = clean(a.Description)
  const types = [
    ['Solar', /\b(?:PHOTOVOLTAIC|SOLAR PANELS?|SOLAR PV)\b/],
    ['MechanicalHVAC', /\b(?:AIR-CON|AIR CONDITIONING|FURNACE|HEAT PUMP|HVAC)\b/],
    [
      'Electrical',
      /\b(?:ELECTRIC(?:AL)? (?:SERVICE|METER|PANEL)|CIRCUITS?|RECEPTACLES?|SUB PANEL|WIRING)\b/,
    ],
    ['Plumbing', /\b(?:PLUMBING|WATER HEATERS?)\b/],
    ['Roofing', /\b(?:REROOF|ROOFING|ROOF REPLACEMENT)\b/],
    ['Fencing', /\b(?:FENCE|FENCING)\b/],
    ['Demolition', /^(?:DEMOLISH|RAZE) (?:THE )?(?:EXISTING )?(?:BUILDING|HOUSE|STRUCTURE)\b/],
  ].filter(([, re]) => re.test(t))
  const type = types.length === 1 ? types[0][0] : null
  const action = /^REPLACE\b/.test(t)
    ? 'Replacement'
    : /^REPAIR\b/.test(t)
      ? 'Repair'
      : /^ALTERATIONS?\b/.test(t)
        ? 'Alteration'
        : /^NEW CONSTRUCTION\b/.test(t)
          ? 'New'
          : type === 'Demolition'
            ? 'Remove'
            : null
  return { improvement_type: type, improvement_action: action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.method !== 'GET' ||
    request.url !== url
  )
    throw invalidSourceRecord;
  const a = permit(JSON.parse(await readCapture('permit')), request.multiValueQueryString)
  if (input.captures.request_identifier !== a.CaseNumber) throw invalidSourceRecord;
  const addr = site(a)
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
    permit_number: a.CaseNumber,
    permit_issue_date: issued(a.IssuedDate),
    ...work(a),
    improvement_status: 'Permitted',
    contractor_type: null,
    completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: a.BLOCKLOT })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await emit('file', {
    name: 'City of Baltimore DHCD - Housing and Building Permit ' + a.CaseNumber,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll('+', '%20'),
  })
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
