// City of Savannah's public commercial, residential and site permit layers.
const layers = {
  'Building Commercial Permit': 'BuildingPermit_FC/MapServer/0',
  'Building Residential Permit': 'BuildingPermit_FC/MapServer/1',
  'Site Development Permit': 'BuildingPermit/MapServer/0',
}
const endpoint = (type) =>
  'https://pub.sagis.org/arcgis/rest/services/Savannah/' +
  layers[type] +
  '/query'
const fields = ['OBJECTID', 'PermitNumber', 'PermitType', 'IssuedDate_DATE']
function valid(row) {
  return (
    row &&
    Number.isSafeInteger(row.OBJECTID) &&
    row.OBJECTID > 0 &&
    typeof row.PermitNumber === 'string' &&
    /^[A-Z0-9-]+$/i.test(row.PermitNumber) &&
    Object.hasOwn(layers, row.PermitType) &&
    Number.isSafeInteger(row.IssuedDate_DATE) &&
    row.IssuedDate_DATE > 0 &&
    row.IssuedDate_DATE % 86400000 === 0
  )
}
function single(data, type, id) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !valid(a) ||
    a.PermitType !== type ||
    a.OBJECTID !== id
  )
    throw invalidSourceRecord;
  return a
}
const detail = (id) => ({
  where: ['OBJECTID=' + id],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const suffixes =
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  )
const clean = (x) =>
  x == null || x === 'Null' ? '' : String(x).trim().replace(/\s+/g, ' ')
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNADDRESSED|UNLISTED|NOT ASSIGNED|NOT AVAILABLE|NONE|TBD|TBA|NULL|N A|NA|UNK|NO ADDRESS|NO NAME|NO SITUS|NO STREET|NONAME|PENDING|VACANT|MULTIPLE|VARIOUS|WITHHELD|REDACTED|X+|UNDEFINED|T B D|TO BE DETERMINED)\b/i
const suffix = (s) =>
  suffixes.find((k) => k.toUpperCase() === s) ||
  {
    STREET: 'St',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    LANE: 'Ln',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    PLACE: 'Pl',
    TERRACE: 'Ter',
  }[s]
const direction = (s) =>
  /^(N|E|S|W|NW|NE|SW|SE)$/.test(s)
    ? s
    : { NORTH: 'N', EAST: 'E', SOUTH: 'S', WEST: 'W' }[s]
function street(number, pre, name, type, post, unit) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    bad.test(name.replace(/\./g, '')) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    /\b(?:PO BOX|BOX|APT|SUITE|STE|UNIT|BLDG|LOT|N|E|W|S|SE|SW|NE|NW)\b| \d+$/.test(
      name,
    ) ||
    (pre && !direction(pre)) ||
    (post && !direction(post)) ||
    (type && !suffix(type)) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        bad.test(unit) ||
        /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix(type) || null,
    street_pre_directional_text: direction(pre) || null,
    street_post_directional_text: direction(post) || null,
    unit_identifier: unit || null,
    route_number: null,
    country_code: 'US',
    state_code: 'GA',
    county_name: 'Chatham',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function parseLine(s) {
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |SUITE |STE |#\s*)([A-Z0-9-]+))?$/.exec(
      clean(s).toUpperCase(),
    )
  if (!m) throw Error('Missing situs')
  const words = m[2].split(' ')
  const pre = words.length > 2 && direction(words[0]) ? words.shift() : ''
  const post = words.length > 2 && direction(words.at(-1)) ? words.pop() : ''
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : ''
  if (!type && words.length > 1 && suffix(words.at(-2)))
    throw Error('Missing or ambiguous address unit')
  return street(m[1], pre, words.join(' '), type, post, m[3])
}
function verify(request, url, q) {
  const p = request?.multiValueQueryString
  if (
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(p || {}).length !== Object.keys(q).length ||
    Object.entries(q).some(
      ([k, v]) => !Array.isArray(p[k]) || p[k].length !== 1 || p[k][0] !== v[0],
    )
  )
    throw Error('Unexpected SAGIS request')
}
function fileURL(request) {
  return (
    request.url +
    '?' +
    Object.entries(request.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/\*/g, '%2A'))
      .join('&')
  )
}
function day(label, epoch) {
  if (epoch == null && !label) return null
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || epoch % 86400000)
    throw Error('Invalid permit date')
  const iso = new Date(epoch).toISOString().slice(0, 10)
  const [y, m, d] = iso.split('-')
  if (label !== m + '/' + d + '/' + y) throw Error('Conflicting permit dates')
  return iso
}
function classification(a) {
  const work = clean(a.WorkClass).toUpperCase()
  if (/^DEMOLITION\b/.test(work)) return ['Demolition', 'Remove']
  if (work === 'ADDITION') return ['BuildingAddition', 'Addition']
  const description = clean(a.Description)
  if (a.PermitType === 'Site Development Permit')
    return [
      'SiteDevelopment',
      /\b(?:construct (?:a )?new|new construction)\b/i.test(description)
        ? 'New'
        : null,
    ]
  if (
    /^(?:RE-?ROOF|(?:COMPLETE )?(?:SHINGLE|ROOF) REPLACEMENT|REPLACE (?:THE )?ROOF)\b/i.test(
      description,
    )
  )
    return ['Roofing', 'Replacement']
  const action = /^(?:REPLACE\b|[^.]{0,70}\bREPLACEMENT\b)/i.test(description)
    ? 'Replacement'
    : {
        NEW: 'New',
        RENOVATION: 'Alteration',
        ALTERATION: 'Alteration',
        REPAIR: 'Repair',
        REPLACEMENT: 'Replacement',
      }[work] || null
  return [
    a.PermitType === 'Building Residential Permit'
      ? 'ResidentialConstruction'
      : 'CommercialConstruction',
    action,
  ]
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...others] = input.captures.captures
  if (others.length || c?.name !== 'permit')
    throw invalidSourceRecord;
  const type = Object.keys(layers).find((t) => endpoint(t) === c.request.url)
  const id = Number(
    /^OBJECTID=(\d+)$/.exec(c.request.multiValueQueryString?.where?.[0])?.[1],
  )
  if (!type || !Number.isSafeInteger(id)) throw invalidSourceRecord;
  verify(c.request, endpoint(type), detail(id))
  const a = single(JSON.parse(await readCapture(c.name)), type, id)
  const issue = day(a.IssuedDate, a.IssuedDate_DATE),
    closed = day(a.FinalizedDate, a.FinalizedDate_DATE)
  if (!issue || (closed && closed < issue))
    throw Error('Invalid permit chronology')
  const site = parseLine(a.Address)
  const pin = clean(a.PIN)
  if (pin && !/^[1-9]\d{4}[ A-Z0-9]\d{5}[A-Z0-9]{0,4}$/.test(pin))
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(name, fields) {
    await writeJson(name, fields)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.permit,
    )
  const [improvement_type, improvement_action] = classification(a)
  const status =
    {
      ISSUED: 'Permitted',
      COMPLETED: 'Completed',
      COMPLETE: 'Completed',
      CANCELLED: 'Cancelled',
      CANCELED: 'Cancelled',
      'IN PROGRESS': 'InProgress',
      'ON HOLD': 'OnHold',
    }[clean(a.PermitStatus).toUpperCase()] || null
  const name = 'property_improvement'
  await emit(name, {
    permit_number: a.PermitNumber,
    permit_issue_date: issue,
    ...(closed ? { permit_close_date: closed } : {}),
    improvement_type,
    improvement_action,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', name, 'normalized_address')
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await emit('property', {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', name)
    await link('parcel_has_property_improvement', 'parcel', name)
  }
  await emit('file', {
    name: a.PermitNumber + ' ' + type,
    original_url: fileURL(c.request),
  })
  await link('property_improvement_has_file', name, 'file')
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
