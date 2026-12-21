const sources = {
  'm88u-pqki': 'BUILDING RESIDENTIAL PERMIT',
  'i26v-w6bd': 'COMMERCIAL BUILDING',
}
function url(dataset) {
  if (!Object.hasOwn(sources, dataset)) throw Error('Invalid permit dataset')
  return 'https://data.montgomerycountymd.gov/resource/' + dataset + '.json'
}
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
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(s)
  )
    throw Error('Invalid DPS timestamp')
  return date(s.slice(0, 10))
}
function number(s) {
  if (typeof s !== 'string' || !/^[1-9]\d{3,7}$/.test(s)) throw Error('Invalid permit number')
  return s
}
function permit(rows, dataset, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0]
  day(r.issueddate)
  if (
    !q ||
    Object.keys(q).sort().join() !== 'issueddate,permitno' ||
    JSON.stringify(q.permitno) !== JSON.stringify([number(r.permitno)]) ||
    JSON.stringify(q.issueddate) !== JSON.stringify([r.issueddate]) ||
    r.applicationtype !== sources[dataset] ||
    r.state !== 'MD'
  )
    throw Error('Conflicting permit, date or jurisdiction')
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
    !/^(?:20[789]|217)\d\d$/.test(zip) ||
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
    county_name: 'Montgomery',
    state_code: 'MD',
    country_code: 'US',
  }
}

function site(r) {
  const [num, pre, name, type, post, city, zip] = [
    r.stno,
    r.predir,
    r.stname,
    r.suffix,
    r.postdir,
    r.city,
    r.zip,
  ].map(clean)
  // DPS has no separate apartment field. Only an explicit, singular unit in
  // the work location narrative of a multifamily permit identifies the unit.
  const description = clean(r.description)
  const multi = /\b(?:MULTIFAMILY|CONDO|APARTMENT)\b/.test(clean(r.usecode))
  const unit = multi
    ? /(?:^|[,;] *)UNIT +#?([1-9]\d*[A-Z]?) +(?:BATHROOM|KITCHEN|INTERIOR|REMODEL)\b/.exec(
        description,
      )?.[1]
    : ''
  const mentions =
    description.match(
      /\b(?:UNITS?|SUITES?|STE|APT|APARTMENTS?|CONDO|BLDG|BUILDING) *#? *[A-Z-]*\d|#\d/g,
    ) || []
  if (
    !type ||
    /\b(?:UNIT|STE|SUITE|APT|BLDG|LOT|AND)\b/.test(name) ||
    (multi && !unit) ||
    mentions.length !== (unit ? 1 : 0) ||
    (!unit && /\b(?:CONDO|APARTMENT|MULTIFAMILY)\b/.test(description))
  )
    throw invalidSourceRecord;
  if (r.location?.human_address) {
    const h = JSON.parse(r.location.human_address)
    if (
      clean(h.address) !== [num, pre, name, type, post].filter(Boolean).join(' ') ||
      clean(h.city) !== city ||
      clean(h.zip) !== zip ||
      clean(h.state) !== 'MD'
    )
      throw invalidSourceRecord;
  }
  return address(num, pre, name, type, post, unit, city, zip, '')
}
function classify(r) {
  const work = clean(r.description)
  const action =
    {
      ALTER: 'Alteration',
      ADD: 'Addition',
      CONSTRUCT: 'New',
      INSTALL: 'New',
      REPLACE: 'Replacement',
      'RESTORE AND / OR REPAIR': 'Repair',
      REMOVE: 'Remove',
    }[r.worktype] ?? null
  if (/\bSOLAR (?:PV|PANELS?|SHINGLES|ARRAY|SYSTEM)\b/.test(work)) return ['Solar', action]
  if (/\bFENC(?:E|ING)\b/.test(work)) return ['Fencing', action]
  if (action === 'Addition') return ['BuildingAddition', action]
  if (r.worktype === 'CONSTRUCT' && r.usecode === 'SINGLE FAMILY DWELLING')
    return ['ResidentialConstruction', action]
  return ['GeneralBuilding', action]
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    request = captures[0]?.request
  const dataset = Object.keys(sources).find((key) => url(key) === request?.url)
  if (
    !dataset ||
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request.method !== 'GET'
  )
    throw invalidSourceRecord;
  const r = permit(JSON.parse(await readCapture('permit')), dataset, request.multiValueQueryString)
  if (input.captures.request_identifier !== r.permitno) throw invalidSourceRecord;
  const addr = site(r),
    issued = day(r.issueddate),
    received = r.addeddate ? day(r.addeddate) : null,
    final = r.finaleddate ? day(r.finaleddate) : null
  const today = new Date().toISOString().slice(0, 10)
  if (
    issued > today ||
    received > issued ||
    (final && (final < issued || final > today || r.status !== 'Finaled'))
  )
    throw Error('Invalid permit chronology or status')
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
    permit_number: r.permitno,
    permit_issue_date: issued,
    application_received_date: received,
    improvement_type,
    improvement_action,
    improvement_status:
      {
        Issued: 'Permitted',
        Finaled: 'Completed',
        Completed: 'Completed',
        'Stop Work': 'OnHold',
        Cancelled: 'Cancelled',
      }[r.status] ?? null,
    contractor_type: null,
    completion_date: final,
    final_inspection_date: final,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: [
      'Montgomery DPS',
      r.permitno,
      r.status,
      r.applicationtype,
      r.worktype,
      r.usecode,
      r.description,
    ]
      .filter(Boolean)
      .join(' - '),
    original_url: input.captures.sourceUrl,
    document_type: 'BuildingPermit',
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
