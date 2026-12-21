const url = 'https://data.princegeorgescountymd.gov/resource/245r-4wz8.json'
const cases = [
  'Building Addition',
  'Building Alteration',
  'Building New Construction',
  'Raze Permit',
  'Electrical Charging Station',
  'Site Road Driveway Permit',
  'Site Road Infill Permit',
  'Site Road Major Permit',
  'Site Road Minor Permit',
  'Sign Permit Application',
]

function iso(date) {
  const s = String(date).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}

function check(row) {
  if (
    typeof row.row_id !== 'string' ||
    !/^row-[a-z0-9._~-]+$/i.test(row.row_id) ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(row.permit_number) ||
    !/^\d\d\/\d\d\/\d{4}$/.test(row.permit_issued_date) ||
    !cases.includes(row.case_type)
  )
    throw invalidSourceRecord;
  const date = iso(row.permit_issued_date)
  if (date < '2023-05-01' || date > new Date().toISOString().slice(0, 10))
    throw invalidSourceRecord;
  return date
}

function query(id, number, date) {
  return {
    $select: ['*,:id as row_id'],
    $where: [":id='" + id + "'"],
    permit_number: [number],
    permit_issued_date: [date],
  }
}

function permit(rows, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const row = rows[0]
  check(row)
  const expected = query(row.row_id, row.permit_number, row.permit_issued_date)
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw Error('DPIE permit does not match request')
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
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^20[67]\d\d$/.test(zip) ||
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
    county_name: "Prince George's",
    state_code: 'MD',
    country_code: 'US',
  }
}

function site(row) {
  if (row.state !== 'MD') throw invalidSourceRecord;
  const words = clean(row.street_address).replace(/\./g, '').split(' ')
  const n = words.shift()
  const index = words.findIndex((w) => /^(?:#.*|UNIT|SUITE|STE|APT)$/.test(w))
  let unit = clean(row.unit).replace(/^(?:#|UNIT |SUITE |STE |APT )\s*/, '')
  if (row.unit && !unit) throw invalidSourceRecord;
  if (index >= 0) {
    const inline = words
      .splice(index)
      .join(' ')
      .replace(/^(?:#|UNIT |SUITE |STE |APT )\s*/, '')
    if (!inline || /^(?:UNIT|APT|STE|SUITE)$/.test(inline) || (unit && unit !== inline))
      throw invalidSourceRecord;
    unit = inline
  }
  const pre = direction.test(words[0]) ? words.shift() : ''
  const post = direction.test(words.at(-1)) ? words.pop() : ''
  const type = words.pop()
  if (!type || /[#,/&]| AND |\b(?:LOT|BLOCK|BLDG)\b/.test(words.join(' ')))
    throw invalidSourceRecord;
  const [zip, plus, ...extra] = clean(row.zip_code).split('-')
  if (extra.length) throw Error('Invalid permit ZIP')
  return address(n, pre, words.join(' '), type, post, unit, clean(row.city), zip, plus)
}

function classification(row) {
  switch (row.case_type) {
    case 'Building Addition':
      return ['BuildingAddition', 'Addition']
    case 'Building Alteration':
      return ['GeneralBuilding', 'Alteration']
    case 'Building New Construction':
      if (row.application_type === 'Residential Application')
        return ['ResidentialConstruction', 'New']
      if (row.application_type === 'Commercial Application')
        return ['CommercialConstruction', 'New']
      return ['GeneralBuilding', 'New']
    case 'Raze Permit':
      return ['Demolition', 'Remove']
    case 'Site Road Driveway Permit':
      return ['DrivewayPermit', null]
    case 'Electrical Charging Station':
      return ['Electrical', null]
    case 'Sign Permit Application':
      return [null, null]
    default:
      return ['SiteDevelopment', null]
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.url !== url ||
    request.method !== 'GET'
  )
    throw invalidSourceRecord;
  const row = permit(JSON.parse(await readCapture('permit')), request.multiValueQueryString)
  if (input.captures.request_identifier !== row.row_id) throw invalidSourceRecord;
  if (
    (row.application_type === 'Residential Application' &&
      /^Commercial\b/i.test(row.permit_type)) ||
    (row.application_type === 'Commercial Application' && /^Residential\b/i.test(row.permit_type))
  )
    throw invalidSourceRecord;
  const addr = site(row)
  const [improvement_type, improvement_action] = classification(row)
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
    permit_number: row.permit_number,
    permit_issue_date: iso(row.permit_issued_date),
    improvement_type,
    improvement_action,
    improvement_status: 'Permitted',
    contractor_type: null,
    completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: ['DPIE', row.permit_number, row.application_type, row.case_type, row.permit_type]
      .filter(Boolean)
      .join(' - '),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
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
