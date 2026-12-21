const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}

// TRPC's residential permit ID identifies the reported permit within this service.
const url =
  'https://services1.arcgis.com/MA2nPVLxVTdAZLej/arcgis/rest/services/Residential_Building_Permits/FeatureServer/0/query'
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'ISSUEDATE,PERMITID' ||
    !Number.isSafeInteger(row.PERMITID) ||
    row.PERMITID < 1 ||
    !Number.isSafeInteger(row.ISSUEDATE) ||
    row.ISSUEDATE < Date.UTC(1990, 0, 1)
  )
    throw invalidSourceRecord;
  return new Date(row.ISSUEDATE).toISOString().slice(0, 10)
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function query(id) {
  return {
    where: ['PERMITID=' + id],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function check(data, row) {
  const day = selector(row),
    rows = records(data),
    a = rows[0]
  if (
    rows.length !== 1 ||
    a.PERMITID !== row.PERMITID ||
    a.ISSUEDATE !== row.ISSUEDATE ||
    typeof a.PARNUM !== 'string' ||
    !/^(?!0+$)\d{11}$/.test(a.PARNUM) ||
    a.LINKPARCEL_NO !== a.PARNUM ||
    clean(a.MASTER_PARCEL) !== 'NO' ||
    a.STATE !== 'WA' ||
    !a.IJURIS_Desc ||
    !(a.DWELLINGS > 0) ||
    !Number.isInteger(a.DWELLINGS) ||
    !a.BPTYPE_Desc ||
    { SF: 'Single-family', MF: 'Multifamily', MH: 'Manufactured Home' }[
      a.BPTYPE
    ] !== a.BPTYPE_Desc
  )
    throw invalidSourceRecord;
  const site = address(a.SITEADDR, a.ADDRUNIT, a.CITY, a.ZIP5)
  const line = clean([a.ADDRNUM, a.ADDRTEXT, a.DIRECTIONAL].join(' '))
  if (
    !a.ADDRNUM ||
    !a.ADDRTEXT ||
    JSON.stringify(address(line, a.ADDRUNIT, a.CITY, a.ZIP5)) !==
      JSON.stringify(site)
  )
    throw invalidSourceRecord;
  return { a, site, day }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [cap, ...more] = input.captures.captures
  const m = /^permit-(\d+)-(\d+)$/.exec(cap?.name)
  if (!m || more.length) throw Error('Expected one dated permit capture')
  const row = { PERMITID: Number(m[1]), ISSUEDATE: Number(m[2]) }
  const req = cap.request,
    q = req?.multiValueQueryString,
    want = query(row.PERMITID)
  if (
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(want).length ||
    Object.keys(want).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]),
    )
  )
    throw Error('Conflicting permit request')
  const { a, site, day } = check(JSON.parse(await readCapture(cap.name)), row)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const src = 'source_http_request',
    permit = 'property_improvement'
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, src)
  }
  await writeJson(src, req)
  await link(
    'source_http_request_has_source_document',
    src,
    input.capture_documents[cap.name],
  )
  await emit('normalized_address', site)
  await emit('parcel', { parcel_identifier: a.PARNUM })

  await emit(permit, {
    permit_number: String(a.PERMITID),
    permit_issue_date: day,
    completion_date: null,
    contractor_type: null,
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Permitted',
  })
  await link('parcel_has_property_improvement', 'parcel', permit)
  await link('property_improvement_has_address', permit, 'normalized_address')
  await emit('property', {
    parcel_identifier: a.PARNUM,
    property_legal_description_text: null,
    property_type: 'LandParcel',
  })
  await link('property_has_property_improvement', 'property', permit)
  await emit('file', {
    name:
      'TRPC residential permit ' +
      a.PERMITID +
      ' · ' +
      a.IJURIS_Desc +
      ' · ' +
      a.BPTYPE_Desc +
      ' · dwellings ' +
      a.DWELLINGS,
    original_url:
      url +
      '?where=PERMITID%3D' +
      a.PERMITID +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', permit, 'file')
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
