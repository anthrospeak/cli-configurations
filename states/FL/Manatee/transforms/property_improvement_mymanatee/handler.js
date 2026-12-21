const url =
  'https://www.mymanatee.org/gisbads/rest/services/Permit/permitlinks/FeatureServer/1/query'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()

function date(v) {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    throw invalidSourceRecord;
  return v
}

function address(a) {
  const house = text(a.HOUSE),
    street = text(a.STREETNAME),
    city = text(a.CITY)
  const suffix = text(a.STREETSUFFIX),
    direction = text(a.STREETDIR),
    unit = text(a.UNITNUM).replace(/^#\s*/, '')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(house) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/^[A-Z][A-Z '.-]*$/.test(city) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|REDACTED|CONFIDENTIAL|VACANT|UNNAMED|NONE|TBD|NULL|NO ADDRESS|NOT ASSIGNED|P\.? ?O\.? BOX)\b/.test(
      [street, city, unit].join(' '),
    ) ||
    /\b(UNIT|SUITE|STE|APT)\b/.test(street) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (direction && !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (suffix && !/^[A-Z]+$/.test(suffix))
  )
    throw invalidSourceRecord;
  return {
    street_number: house,
    street_name: street,
    street_pre_directional_text: null,
    street_post_directional_text: direction || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: street.match(/^(?:SR|US|CR) (\d+)$/)?.[1] || null,
    city_name: city,
    county_name: 'Manatee',
    state_code: 'FL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

function improvement(a) {
  const kind = text(a.PERMITTYPE).replace(/ EXPRESS$/, '')
  const types = {
    ELECTRICAL: 'Electrical',
    MECHANICAL: 'MechanicalHVAC',
    PLUMBING: 'Plumbing',
    'DOOR AND WINDOW': 'ExteriorOpeningsAndFinishes',
    'SIDING-FASCIA_SOFFIT': 'ExteriorOpeningsAndFinishes',
    ROOF: 'Roofing',
    'ROOF STANDARD': 'Roofing',
    'COMMERCIAL ROOF': 'Roofing',
    RESIDENTIAL: 'ResidentialConstruction',
    COMMERCIAL: 'CommercialConstruction',
    'ACCESSORY STRUCTURE': 'GeneralBuilding',
    'WATERFRONT STRUCTURE': 'DockAndShore',
    POOL_SPA: 'PoolSpaInstallation',
    FENCE: 'Fencing',
    SOLAR: 'Solar',
    DEMOLITION: 'Demolition',
    GAS: 'GasInstallation',
    'FIRE ALARM': 'FireProtectionSystem',
    'FIRE SPRINKLER': 'FireProtectionSystem',
  }
  const status = {
    CLOSED: 'Completed',
    'PERMIT ISSUED': 'Permitted',
    'PERMIT EXTENSION APPROVED': 'Permitted',
    'INSPECTION PASSED': 'InProgress',
    'ON HOLD': 'OnHold',
    CANCELED: 'Cancelled',
    CANCELLED: 'Cancelled',
  }
  // The county publishes job valuation, expiration and certificate dates separately.
  // None is a permit fee, close date or final inspection date.
  const record = {
    permit_number: a.PERMITNUM,
    permit_issue_date: date(a.ISSUED),
    application_received_date: a.APPLYDATE ? date(a.APPLYDATE) : null,
    improvement_type: types[kind] || null,
    improvement_status: status[text(a.B1_APPL_STATUS)] || null,
    contractor_type: null,
    completion_date: null,
  }
  if (
    record.application_received_date &&
    record.application_received_date > record.permit_issue_date
  )
    throw invalidSourceRecord;
  const actions = {
    NEW: 'New',
    REPLACEMENT: 'Replacement',
    REPAIR: 'Repair',
    ADDITION: 'Addition',
    ALTERATION: 'Alteration',
    DEMOLITION: 'Remove',
  }
  const action =
    actions[text(a.ALTERATIONADDITION)] || actions[text(a.BUILDINGTYPE)] || actions[kind]
  if (action) record.improvement_action = action
  else if (/^(?:NCRQD:?\s*)?(?:INSTALLATION OF |NEW CONSTRUCTION\b)/.test(text(a.NOTE)))
    record.improvement_action = 'New'
  return record
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const request = captures[0].request
  const result = JSON.parse(await readCapture('permit'))
  if (
    result.error ||
    result.exceededTransferLimit ||
    !Array.isArray(result.features) ||
    result.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = result.features[0].attributes
  const query = request.multiValueQueryString
  const where =
    'OBJECTID = ' +
    a.OBJECTID +
    " AND PERMITNUM = '" +
    a.PERMITNUM +
    "' AND ISSUED = '" +
    date(a.ISSUED) +
    "'"
  const expected = {
    where,
    outFields: '*',
    orderByFields: 'OBJECTID ASC',
    returnGeometry: 'false',
    f: 'json',
  }
  if (
    input.captures.request_identifier !== a.PERMITNUM ||
    request.method !== 'GET' ||
    request.url !== url ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID < 1 ||
    typeof a.PERMITNUM !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.\/-]*$/.test(a.PERMITNUM) ||
    Object.keys(query).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(query[k]) !== JSON.stringify([expected[k]]))
  )
    throw invalidSourceRecord;
  const id = a.PARCEL_ID
  if (typeof id !== 'string' || !/^\d{5,12}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  const site = address(a)
  const notedUnit = text(a.NOTE).match(/\bUNIT\s+([A-Z0-9-]+)\s+BUILDING\b/)?.[1]
  if (notedUnit && site.unit_identifier && notedUnit !== site.unit_identifier)
    throw invalidSourceRecord;
  const work = improvement(a)
  const source = 'source_http_request_permit'
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, source)
  }
  await writeJson(source, request)
  await link('source_http_request_has_source_document', source, input.capture_documents.permit)
  await emit('parcel', { parcel_identifier: id })
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await emit('normalized_address', site)
  await emit('property_improvement', work)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  if (a.DEEPLINK) {
    const keys = [a.B1_PER_ID1, a.B1_PER_ID2, a.B1_PER_ID3]
    if (
      !/^https:\/\/aca(?:3|-prod)\.accela\.com\/MANATEE\/Cap\/CapDetail\.aspx\?/i.test(
        a.DEEPLINK,
      ) ||
      keys.some(
        (k, i) =>
          !k ||
          a.DEEPLINK.split(/[?&]/)
            .filter((v) => v.startsWith('capID' + (i + 1) + '='))
            .join() !==
            'capID' + (i + 1) + '=' + k,
      )
    )
      throw Error('Conflicting permit record link')
    await emit('file', {
      name: 'Manatee County building permit ' + a.PERMITNUM,
      document_type: 'BuildingPermit',
      original_url: a.DEEPLINK,
    })
    await link('property_improvement_has_file', 'property_improvement', 'file')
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
