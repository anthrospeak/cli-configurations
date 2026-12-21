const root = 'https://dallasga-energovpub.tylerhost.net/Apps/SelfService/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Dallas, GA',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase())
// EnerGov detail uses UTC. Dallas observes US Eastern time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007)
    throw Error('Unsupported permit timestamp')
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - hours * 3600000).toISOString().slice(0, 10)
}
function address(r) {
  const a = r.MainAddressInfo
  const norm = (s) => upper(s).replace(/,/g, '').replace(/\s+/g, ' ')
  if (
    !a ||
    a.AddressProtected ||
    (clean(a.Country) && !/^US(A)?$/.test(upper(a.Country))) ||
    upper(a.AddressType) !== 'LOCATION' ||
    clean(a.POBox) ||
    clean(a.RuralRoute) ||
    clean(a.AddressLine3) ||
    !/^([1-9]\d{0,5}[A-Z]?)$/.test(upper(a.AddressLine1)) ||
    /^9{5,}$/.test(upper(a.AddressLine1)) ||
    !/^[A-Z0-9 .'-]+$/.test(upper(a.AddressLine2)) ||
    !/[A-Z]/.test(upper(a.AddressLine2)) ||
    !/^[A-Z][A-Z .'-]*$/.test(upper(a.City)) ||
    /\b(?:APT|UNIT|SUITE|STE)\b|#/.test(upper(a.AddressLine2)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PreDirection)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PostDirection)) ||
    (clean(a.UnitOrSuite) &&
      (!/^(?:LOT |APT |UNIT |STE |SUITE )?[A-Z0-9][A-Z0-9-]*$/.test(upper(a.UnitOrSuite)) ||
        /^(?:.* )?0+$/.test(upper(a.UnitOrSuite)))) ||
    (clean(a.County) && !/^PAULDING(?: COUNTY)?$/.test(upper(a.County))) ||
    !/^DALLAS, ?GA$/.test(upper(r.DistrictName)) ||
    a.GeneralDelivery ||
    /\b(?:UNK|NULL|NONE|UNKNOWN|TBD|UNINCORPORATED|UNASSIGNED)\b/.test(upper(a.City)) ||
    upper(a.State) !== 'GA' ||
    !/^3\d{4}(?:-\d{4})?$/.test(clean(a.PostalCode)) ||
    /\b(UNK|UNKNOWN|VACANT|UNASSIGNED|NONE|NULL|N\/A|UNNAMED|NA|PENDING|TBD|MULTIPLE|VARIOUS|TEST|UNDEFINED|NO NAME|REDACTED|NO ADDRESS|NOT ASSIGNED|UNAVAILABLE)\b/.test(
      upper(r.MainAddress),
    )
  )
    throw invalidSourceRecord;
  const line = [
    a.AddressLine1,
    a.PreDirection,
    a.AddressLine2,
    a.StreetType,
    a.PostDirection,
    clean(a.UnitOrSuite) ? 'Unit/Suite: ' + a.UnitOrSuite : '',
    a.City,
    a.State,
    a.PostalCode,
  ].join(' ')
  if (norm(r.MainAddress) !== norm(line)) throw Error('Conflicting street, unit or locality')
  const [postal_code, plus] = clean(a.PostalCode).split('-')
  return {
    street_number: upper(a.AddressLine1),
    street_name: upper(a.AddressLine2),
    street_suffix_type: title(clean(a.StreetType)) || null,
    street_pre_directional_text: upper(a.PreDirection) || null,
    street_post_directional_text: upper(a.PostDirection) || null,
    city_name: upper(a.City),
    state_code: upper(a.State),
    postal_code,
    plus_four_postal_code: plus || null,
    unit_identifier: upper(a.UnitOrSuite) || null,
    route_number: null,
    county_name: 'Paulding',
    country_code: 'US',
  }
}

function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description)
  const improvement_type =
    {
      BUILDING: /RESIDENTIAL/.test(type)
        ? 'ResidentialConstruction'
        : /COMMERCIAL/.test(type)
          ? 'CommercialConstruction'
          : 'GeneralBuilding',
      ELECTRICAL: 'Electrical',
      HVAC: 'MechanicalHVAC',
      MECHANICAL: 'MechanicalHVAC',
      PLUMBING: 'Plumbing',
      DEMOLITION: 'Demolition',
      'LAND DISTURBANCE PERMIT': 'SiteDevelopment',
      'RESIDENTIAL BUILDING': 'ResidentialConstruction',
      'COMMERCIAL BUILDING': 'CommercialConstruction',
      'UTILITIES PERMIT / RIGHT OF WAY ENCROACHMENT': 'RightOfWayPermit',
      POOL: 'PoolSpaInstallation',
      ROOFING: 'Roofing',
      SOLAR: 'Solar',
    }[type.split(' (')[0].split(' - ')[0]] ||
    (/RESIDENTIAL.*BUILDING|BUILDING.*RESIDENTIAL/.test(type)
      ? 'ResidentialConstruction'
      : /COMMERCIAL.*BUILDING|BUILDING.*COMMERCIAL/.test(type)
        ? 'CommercialConstruction'
        : null)
  const improvement_action =
    type === 'DEMOLITION'
      ? 'Remove'
      : /\b(?:REPLACEMENT|REPLACE)\b/.test(desc)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\b(?:ALTERATION|RENOVATION)\b/.test(work)
            ? 'Alteration'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /^NEW\b/.test(work)
                ? 'New'
                : null
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures,
    req = capture?.request
  const id = req?.json?.EntityId
  if (
    input.captures.captures.length !== 1 ||
    !guid.test(id) ||
    req.method !== 'POST' ||
    req.url !== root + 'permits/permitdetail' ||
    req.json.ModuleId !== 1 ||
    Object.keys(req.json).sort().join() !== 'EntityId,ModuleId'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(capture.name)),
    r = data.Result
  if (
    !data.Success ||
    !r?.Issued ||
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber || '') ||
    !r.PermitType ||
    /certificate of occupancy/i.test(r.PermitType)
  )
    throw invalidSourceRecord;
  const site = address(r)
  const pin = r.MainParcelNumber?.trim()
  if (
    (pin && !/[1-9]/.test(pin)) ||
    (pin && !/^\d{3}\.\d\.\d\.\d{3}\.\d{4}$/.test(pin)) ||
    (clean(r.MainAddressInfo.ParcelNumber) && clean(r.MainAddressInfo.ParcelNumber) !== clean(pin))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate),
    applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if (
    capture.name !==
    ['permit', id, r.PermitNumber, issued]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
  )
    throw invalidSourceRecord;
  if (!issued || (applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  const source = 'source_http_request'
  // Public tenant headers are needed for replay and omitted by CLI 2.7.
  await writeJson(source, { ...req, headers: { ...req.headers, ...tenant } })
  const doc = input.capture_documents?.[capture.name]
  if (doc) await link('source_http_request_has_source_document', source, doc)
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, source)
  }
  const improvement = 'property_improvement'
  const status =
    {
      FINALIZED: 'Completed',
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null
  await emit(improvement, {
    permit_number: r.PermitNumber,
    application_received_date: applied,
    permit_issue_date: issued,
    permit_close_date: closed,
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', improvement, 'normalized_address')
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', improvement)
    const property = {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }
    if (/\bRESIDENTIAL\b/i.test(r.PermitType)) property.property_usage_type = 'Residential'
    if (/\bCOMMERCIAL\b/i.test(r.PermitType)) property.property_usage_type = 'Commercial'
    await emit('property', property)
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', {
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url:
      'https://dallasga-energovpub.tylerhost.net/Apps/SelfService#/permit/' + r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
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
