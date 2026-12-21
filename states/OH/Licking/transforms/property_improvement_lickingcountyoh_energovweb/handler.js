const root = 'https://lickingcountyoh-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
// EnerGov detail uses UTC. Licking observes US Eastern time.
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
const valid = id => typeof id === 'string' && /^(?!000-|999-)\d{3}-\d{6}-\d{2}\.\d{3}$/.test(id)
const bad = /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED|UNDETERMINED|NOT PROVIDED|INVALID)\b/
const directions = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line,city,zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) || !/^[A-Z][A-Z '-]+$/.test(city) ||
      bad.test(city) || !/^43\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid Licking County situs')
  const parts = m[2].split(' ')
  const post = directions.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  parts.pop()
  const pre = parts.length > 1 && directions.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(p => directions.test(p) || !/[A-Z]/.test(p) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(p))) throw invalidSourceRecord;
  return {
    street_number:m[1], street_name:parts.join(' '), street_suffix_type:suffix,
    street_pre_directional_text:pre, street_post_directional_text:post, unit_identifier:m[3] || null,
    route_number:null, city_name:city, postal_code:zip.slice(0,5), plus_four_postal_code:zip.slice(6) || null,
    county_name:'Licking', state_code:'OH', country_code:'US'
  }
}

function address(r) {
  const a = r.MainAddressInfo
  if (!a || a.AddressProtected !== false || upper(a.AddressType) !== 'LOCATION' ||
      upper(a.State) !== 'OH' || (a.Country && !/^US(A)?$/.test(upper(a.Country))) ||
      (a.County && !/^LICKING( COUNTY)?$/.test(upper(a.County))) || a.GeneralDelivery ||
      [a.AddressLine3,a.POBox,a.RuralRoute,a.ATTN,a.CompSite].some(clean) ||
      !/^[1-9]\d*[A-Z]?$/.test(upper(a.AddressLine1)) || !clean(a.AddressLine2) ||
      [a.PreDirection,a.PostDirection].some(d => clean(d) && !directions.test(upper(d))))
    throw invalidSourceRecord;
  const pin = clean(r.MainParcelNumber) || clean(a.ParcelNumber)
  if ((pin && !valid(pin)) || (clean(a.ParcelNumber) && clean(a.ParcelNumber) !== pin))
    throw invalidSourceRecord;
  const street = [a.AddressLine1,a.PreDirection,a.AddressLine2,a.StreetType,a.PostDirection].map(upper).filter(Boolean).join(' ')
  const unit = upper(a.UnitOrSuite)
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || bad.test(unit) || /^0+$/.test(unit)))
    throw invalidSourceRecord;
  const display = [street,unit,upper(a.City),'OH',clean(a.PostalCode)].filter(Boolean).join(' ')
  if (upper(r.MainAddress).replace(/,/g,'') !== display)
    throw Error('Conflicting street, unit or locality')
  return site(street+(unit ? ' UNIT '+unit : ''),upper(a.City),clean(a.PostalCode))
}


function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description)
  const improvement_type =
    [
      [/ALTERATION|REMODEL/, 'GeneralBuilding'],
      [/DEMOLITION/, 'Demolition'],
      [/POOL/, 'PoolSpaInstallation'],
      [/ELECTRIC/, 'Electrical'],
      [/HVAC|MECHANICAL/, 'MechanicalHVAC'],
      [/PLUMBING/, 'Plumbing'],
      [/ROOF/, 'Roofing'],
      [/DRIVEWAY/, 'DrivewayPermit'],
      [/RIGHT.OF.WAY/, 'RightOfWayPermit'],
      [/SOLAR/, 'Solar'],
      [/ACCESSORY STRUCTURE/, 'GeneralBuilding'],
      [/RESIDENTIAL.*(?:BUILDING|CONSTRUCTION)/, 'ResidentialConstruction'],
      [/COMMERCIAL.*(?:BUILDING|CONSTRUCTION)/, 'CommercialConstruction'],
    ].find(([pattern]) => pattern.test(type))?.[1] || null
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /\b(?:REPLACEMENT|REPLACE)\b/.test(desc)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\b(?:ALTERATION|RENOVATION)\b/.test(work)
            ? 'Alteration'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /^NEW\b/.test(work) || /^INSTALLING (?:INGROUND|IN-GROUND) POOL\b/.test(desc)
                ? 'New'
                : null
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find((c) => c.name.startsWith('permit-')),
    req = capture?.request
  const id = req?.json?.EntityId
  if (
    input.captures.captures.length !== 1 ||
    !guid.test(id) ||
    req.method !== 'POST' ||
    req.url !== root + 'permits/permitdetail' ||
    req.json.ModuleId !== 1 ||
    Object.keys(req.json).length !== 2
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(capture.name)),
    r = data.Result
  if (
    !data.Success ||
    r?.Issued !== true ||
    r.IsLoggedIn !== false ||
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !/^[A-Z0-9]+(?: *- *[A-Z0-9.]+)+$/i.test(r.PermitNumber || '') ||
    !r.PermitType ||
    /certificate of occupancy|^notice\b/i.test(r.PermitType)
  )
    throw invalidSourceRecord;
  const site = address(r)
  const pin = r.MainParcelNumber?.trim() || r.MainAddressInfo.ParcelNumber?.trim()
  if (
    (pin && !valid(pin)) ||
    (clean(r.MainAddressInfo.ParcelNumber) && clean(r.MainAddressInfo.ParcelNumber) !== clean(pin))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate),
    applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if (
    capture.name !==
    ['permit', id, r.PermitNumber, r.IssueDate]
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
  if (!doc) throw Error('Missing permit evidence')
  await link('source_http_request_has_source_document', source, doc)
  async function emit(type, value, name = type, group = source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, group)
  }
  const improvement = 'property_improvement'
  const status =
    {
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      'ISSUED - FULL APPROVAL': 'Permitted',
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
    await emit('property', property)
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', {
    name: r.PermitNumber + ' ' + r.PermitType,
    ...(/Residential|Commercial|In-Ground Pool/i.test(r.PermitType)
      ? { document_type: 'BuildingPermit' }
      : {}),
    original_url:
      'https://lickingcountyoh-energovweb.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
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
