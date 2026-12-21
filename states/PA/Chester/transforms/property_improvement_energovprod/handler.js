// Chester County Health Department, Citizen Self Service. Public tenant.
const root = 'https://energovprod.chesco.org/energov_prod/SelfService/api/energov/'
const tenant = { tenantId: '1', 'Tyler-TenantUrl': 'home', 'Tyler-Tenant-Culture': 'en-US' }
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const supported = (type) =>
  /^HD - (?:Well Permit|Sewage Permit) - .+/i.test(type) &&
  !/Inspection|Test Only|Transfer|Application Only/i.test(type)
const upi = (pin) => typeof pin === 'string' && /^\d{1,2}-[A-Z0-9]+(?:[.-][A-Z0-9]+)+$/.test(pin)
function eastern(stamp) {
  if (!stamp) return null
  const time = Date.parse(stamp),
    year = new Date(time).getUTCFullYear()
  if (
    !Number.isFinite(time) ||
    year < 2007 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(stamp) ||
    new Date(time).toISOString().slice(0, 19) !== stamp.slice(0, 19)
  )
    throw invalidSourceRecord;
  const sunday = (month, day, hour) =>
    Date.UTC(year, month, day + ((7 - new Date(Date.UTC(year, month, day)).getUTCDay()) % 7), hour)
  const offset = time >= sunday(2, 8, 7) && time < sunday(10, 1, 6) ? 4 : 5
  return new Date(time - offset * 3600000).toISOString()
}
function validate(r, id) {
  const a = r?.MainAddressInfo
  if (
    !guid.test(id) ||
    r?.PermitId?.toLowerCase() !== id.toLowerCase() ||
    typeof r.PermitNumber !== 'string' ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber) ||
    !r.IssueDate ||
    r.Issued !== true ||
    !supported(r.PermitType) ||
    !upi(r.MainParcelNumber)
  )
    throw invalidSourceRecord;
  if (
    !r.MainAddress ||
    !a ||
    a.AddressProtected ||
    a.AddressType !== 'Site Location' ||
    a.State !== 'PA' ||
    (a.ParcelNumber && a.ParcelNumber !== r.MainParcelNumber)
  )
    throw invalidSourceRecord;
}

const upper = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(r) {
  const a = r.MainAddressInfo
  const number = upper(a.AddressLine1),
    pre = upper(a.PreDirection),
    name = upper(a.AddressLine2),
    type = upper(a.StreetType),
    post = upper(a.PostDirection),
    unit = upper(a.UnitOrSuite)
  const suffixes = {
    HW: 'Hwy',
    HWY: 'Hwy',
    RD: 'Rd',
    LA: 'Ln',
    LN: 'Ln',
    WY: 'Way',
    WAY: 'Way',
    ST: 'St',
    CT: 'Ct',
    DR: 'Dr',
    AV: 'Ave',
    AVE: 'Ave',
    PL: 'Pl',
    BLVD: 'Blvd',
    PIKE: 'Pike',
    CIR: 'Cir',
    TRL: 'Trl',
  }
  const bad =
    /\b(?:UNKNOWN|UNK|NA|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO NAME|NO STREET|BOX|VACANT|LOT|PENDING|TBA)\b/
  const city = upper(a.City),
    zip = upper(a.PostalCode),
    district = upper(r.DistrictName)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|AND)\b/.test(name) ||
    !Object.hasOwn(suffixes, type) ||
    [pre, post].some((x) => x && !/^(N|S|E|W|NW|NE|SW|SE)$/.test(x))
  )
    throw invalidSourceRecord;
  if (
    upper(a.AddressLine3) ||
    a.POBox ||
    a.GeneralDelivery ||
    (a.County && !/^CHESTER( COUNTY)?$/.test(upper(a.County))) ||
    (unit &&
      (!/^(?:(?:UNIT |APT |STE |SUITE |#) *)?[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        bad.test(unit)))
  )
    throw invalidSourceRecord;
  const identifier = unit.replace(/^(?:UNIT |APT |STE |SUITE |#) */, '')
  if (/^(?:0+|APT|UNIT|STE|SUITE)$/.test(identifier)) throw invalidSourceRecord;
  if (!/^[A-Z][A-Z '-]+$/.test(city) || bad.test(city) || !/^1[789]\d{3}(-\d{4})?$/.test(zip))
    throw Error('Invalid permit city or ZIP')
  const street = upper([number, pre, name, type, post, unit].join(' '))
  if (upper(r.MainAddress) !== street + ' ' + city + ', PA ' + zip)
    throw invalidSourceRecord;
  const site = {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Chester',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffixes[type],
    street_post_directional_text: post || null,
    unit_identifier: identifier || null,
    route_number: null,
  }
  // City is the service's own site City. Use only explicit municipal labels for the district.
  if (/^[A-Z][A-Z '-]+ (?:TOWNSHIP|BOROUGH|CITY)$/.test(district) && !bad.test(district))
    site.municipality_name = district
  return site
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request,
    doc = input.capture_documents?.permit
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    !doc ||
    req?.url !== root + 'permits/permitdetail' ||
    req.method !== 'POST' ||
    Object.keys(req.multiValueQueryString || {}).length ||
    req.json?.ModuleId !== 1 ||
    Object.keys(req.json).sort().join() !== 'EntityId,ModuleId'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('permit'))
  if (data.Success !== true || !data.Result) throw Error('Missing public permit')
  const r = data.Result
  validate(r, req.json.EntityId)
  const site = address(r)
  const issued = eastern(r.IssueDate).slice(0, 10),
    applied = eastern(r.ApplyDate)?.slice(0, 10),
    closed = eastern(r.FinalizeDate)?.slice(0, 10)
  if (applied > issued || closed < issued) throw Error('Conflicting permit dates')
  const work = upper(r.WorkClassName)
  if (work && !upper(r.PermitType).endsWith(' - ' + work)) throw Error('Conflicting work class')
  const status =
    {
      'HD - ISSUED': 'Permitted',
      'HD - COMPLETED': 'Completed',
      'HD - ON HOLD': 'OnHold',
      'HD - CANCELLED': 'Cancelled',
      'HD - CANCELED': 'Cancelled',
    }[upper(r.PermitStatus)] || null
  const improvement = {
    permit_number: r.PermitNumber,
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    improvement_status: status,
    improvement_type: /^HD - Well Permit/i.test(r.PermitType) ? 'WellPermit' : 'Plumbing',
    improvement_action: /^NEW\b/.test(work)
      ? 'New'
      : /REPAIR/.test(work)
        ? 'Repair'
        : /REPLACEMENT/.test(work)
          ? 'Replacement'
          : null,
    completion_date: null,
    contractor_type: null,
  }
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const source = 'source_http_request_permit'
  // CLI capture manifests omit the public tenant routing headers used by prepare.
  await writeJson(source, { ...req, headers: { ...req.headers, ...tenant } })
  await link('source_http_request_has_source_document', source, doc)
  async function add(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, source)
  }
  await add('property_improvement', improvement)
  await add('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await add('parcel', { parcel_identifier: r.MainParcelNumber })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await add('property', {
    parcel_identifier: r.MainParcelNumber,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await add('file', {
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url: 'https://energovprod.chesco.org/energov_prod/SelfService/#/permit/' + r.PermitId,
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
