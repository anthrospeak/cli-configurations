const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?:\d{6}-\d|\d{4}-\d{3})-\d{3}-\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^98\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Kitsap',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
// Kitsap DCD publishes issue timestamps as UTC calendar dates.
const url =
  'https://services6.arcgis.com/qt3UCV9x5kB4CwRA/arcgis/rest/services/Permit_Activity_DCD_Permits_view/FeatureServer/0/query'
function day(t) {
  if (!Number.isSafeInteger(t) || t % 86400000 !== 0 || t <= 0)
    throw Error('Invalid DCD date')
  return new Date(t).toISOString().slice(0, 10)
}
function selector(r) {
  if (
    !r ||
    Object.keys(r).sort().join() !== 'DateIssued,Permit_Number' ||
    typeof r.Permit_Number !== 'string' ||
    !/^\d{2}-\d{5}$/.test(r.Permit_Number)
  )
    throw Error('Expected original DCD issue row')
  return day(r.DateIssued)
}
function query(row) {
  const date = selector(row)
  return {
    where: [
      "Permit_Number = '" +
        row.Permit_Number +
        "' AND DateIssued = DATE '" +
        date +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function record(data) {
  const found = rows(data)
  if (found.length !== 1) throw Error('Missing or nonunique DCD permit')
  const r = found[0],
    row = { Permit_Number: r.Permit_Number, DateIssued: r.DateIssued }
  const issued = selector(row)
  if (
    String(r.IssuedYear) !== issued.slice(0, 4) ||
    !Number.isInteger(r.ObjectId) ||
    r.ObjectId < 1
  )
    throw Error('Invalid issued permit')
  const id = validId(r.Parcel_No),
    address = site(r.Site_Address)
  for (const m of clean(r.Project_Name)
    .toUpperCase()
    .matchAll(
      /\b(?:APT|UNIT|SUITE|STE)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (m[1] !== address.unit_identifier) throw invalidSourceRecord;
  }
  if (r.NOA && !r.NOA.endsWith('/' + row.Permit_Number + '.pdf'))
    throw invalidSourceRecord;
  return { r, id, row, issued, address }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const { r, id, row, issued, address } = record(
    JSON.parse(await readCapture('permit')),
  )
  const [capture, ...extra] = input.captures.captures,
    req = capture?.request,
    q = req?.multiValueQueryString,
    expected = query(row)
  if (
    extra.length ||
    capture?.name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (input.captures.sourceUrl !== url + '?' + encoded)
    throw invalidSourceRecord;
  const applied = r.Date_Submitted == null ? null : day(r.Date_Submitted),
    closed = r.DateFinaled == null ? null : day(r.DateFinaled)
  if (
    (applied &&
      (applied > issued || String(r.SubmittedYear) !== applied.slice(0, 4))) ||
    (closed &&
      (closed < issued || String(r.FinaledYear) !== closed.slice(0, 4)))
  )
    throw Error('Conflicting permit dates')
  const status =
    {
      ISSUED: 'Permitted',
      'CLOSED FINALED': 'Completed',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[r.Permit_Status] || null
  if (
    (status === 'Completed') !== !!closed ||
    (status === 'Permitted' && r.Process_State !== 'Issued') ||
    (closed && r.Process_State !== 'Closed')
  )
    throw Error('Inconsistent permit state')
  const work = clean(r.Project_Name).toUpperCase()
  let type,
    action = null
  if (/^R-SFR\//.test(r.Permit_Type)) {
    type = 'ResidentialConstruction'
    if (/REMODEL/.test(r.Permit_Type)) action = 'Alteration'
    else if (/ADDITION/.test(r.Permit_Type)) action = 'Addition'
    else if (/NEW/.test(r.Permit_Type)) action = 'New'
  } else if (/^(R|C)-MECH\/PLUM$/.test(r.Permit_Type)) {
    const hvac =
        /\b(HEAT PUMP|FURNACE|HVAC|AIR CONDITIONER|MINI[- ]SPLIT|AIR HANDLER)\b/.test(
          work,
        ),
      plumbing = /\b(WATER HEATER|PLUMBING|WATER LINE|TOILET)\b/.test(work)
    if (hvac !== plumbing) type = hvac ? 'MechanicalHVAC' : 'Plumbing'
    else
      type =
        r.Permit_Type[0] === 'R'
          ? 'ResidentialConstruction'
          : 'CommercialConstruction'
  } else if (r.Permit_Type === 'FCPC-SOLAR') type = 'Solar'
  else if (r.Permit_Type === 'MH-LOT') type = 'MobileHomeRV'
  else if (r.Permit_Type === 'C-TENANT IMPROVEMENT') {
    type = 'CommercialConstruction'
    action = 'Alteration'
  } else if (r.Permit_Type === 'C-HOT/MOT') type = 'CommercialConstruction'
  else throw Error('Unsupported DCD permit type')
  if (/(?:^| - )REPLACE(?:MENT)?\b/.test(work)) action = 'Replacement'
  if (/(?:^| - )NEW MANUFACTURED HOME\b/.test(work)) action = 'New'
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const src = 'source_http_request'
  await writeJson(src, req)
  await link(
    'source_http_request_has_source_document',
    src,
    input.capture_documents.permit,
  )
  async function emit(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, src)
  }
  const key = 'property_improvement'
  await emit(key, {
    permit_number: r.Permit_Number,
    permit_issue_date: issued,
    application_received_date: applied,
    permit_close_date: closed,
    improvement_type: type,
    improvement_action: action,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', key, 'normalized_address')
  await emit('parcel', { parcel_identifier: id })
  await link('parcel_has_property_improvement', 'parcel', key)
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    ...(r.Zone ? { zoning: r.Zone } : {}),
  })
  await link('property_has_property_improvement', 'property', key)
  for (const [name, href] of [
    ['DCD', input.captures.sourceUrl.replaceAll('*', '%2A')],
    ['SmartGov', r.SmartGovlink],
    ['NOA', r.NOA],
  ]) {
    if (!href) continue
    if (
      name === 'SmartGov' &&
      !/^https:\/\/co-kitsap-wa\.smartgovcommunity\.com\/Parcels\/ParcelDetail\/Index\/[a-f\d-]+\?_conv=1$/i.test(
        href,
      )
    )
      throw Error('Unexpected SmartGov URL')
    if (
      name === 'NOA' &&
      !/^https:\/\/www\.kitsapgov\.com\/dcd\/NOA\/\d{2}-\d{5}\.pdf$/.test(href)
    )
      throw Error('Unexpected NOA URL')
    const file = 'file_' + name.toLowerCase()
    await emit(
      'file',
      {
        name: 'Kitsap ' + name + ' reference for ' + r.Permit_Number,
        original_url: href,
      },
      file,
    )
    await link('property_improvement_has_file', key, file)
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
