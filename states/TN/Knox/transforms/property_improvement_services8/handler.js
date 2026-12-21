// Issued permits compiled from Knoxville, Knox County and Farragut.
const url =
  'https://services8.arcgis.com/Ty9G85JMF2cDHlRt/arcgis/rest/services/BuildingPermits/FeatureServer/0/query'
const oid = 'OBJECTID'
const number = 'PERMITNUMBER'
const issuer = 'PERMITSOURCE'
const subdivision = 'SUBDIVISION'
const units = 'NUMBERUNITS'
const validPin = (pin) =>
  typeof pin === 'string' && /^(?!000)\d{3}(?:[A-Z]{2}| {2})?\d{3}(?:\d{2}[A-Z]?)?$/.test(pin)
const date = (value) => {
  if (
    !Number.isSafeInteger(value) ||
    value < Date.UTC(1900, 0, 1) ||
    value >= Date.UTC(2100, 0, 1) ||
    value % 86400000
  )
    throw invalidSourceRecord;
  return new Date(value).toISOString().slice(0, 10)
}
function identity(a) {
  if (
    !Number.isSafeInteger(a[oid]) ||
    a[oid] < 1 ||
    typeof a[number] !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(a[number]) ||
    !validPin(a.PARCELID)
  )
    throw Error('Invalid permit identifiers')
  date(a.DATEISSUED)
  return {
    [oid]: String(a[oid]),
    [number]: a[number],
    PARCELID: a.PARCELID,
    DATEISSUED: a.DATEISSUED,
  }
}
function validate(a) {
  const row = identity(a)
  if (
    !['City of Knoxville', 'Knox County', 'Town of Farragut'].includes(a[issuer]) ||
    a.DROP_ ||
    a.DELETEME ||
    typeof a.ADDRESS !== 'string' ||
    !clean(a.PERMITTYPE) ||
    !clean(a.CLASSWORK)
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: a.ADDRESS })
  return { row, site }
}
const query = (row) => ({
  where: [
    oid +
      '=' +
      row[oid] +
      ' AND ' +
      number +
      "='" +
      row[number] +
      "' AND PARCELID='" +
      row.PARCELID +
      "' AND DATEISSUED=DATE '" +
      date(row.DATEISSUED) +
      "'",
  ],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function select(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    data.objectIdFieldName !== oid
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = data.features[0]
  if (
    data.spatialReference?.wkid !== 4326 ||
    !(geometry?.x > -84.36 && geometry.x < -83.63 && geometry.y > 35.78 && geometry.y < 36.22)
  )
    throw invalidSourceRecord;
  return { ...validate(a), a }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (type && suffix(name.split(' ').at(-1)) === suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Knox',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...more] = input.captures.captures
  if (
    more.length ||
    c?.name !== 'permit' ||
    c.type !== 'json' ||
    c.path !== 'captures/permit.json' ||
    Object.keys(c.request ?? {}).length !== 3 ||
    c.request?.url !== url ||
    c.request.method !== 'GET' ||
    !input.capture_documents?.permit
  )
    throw invalidSourceRecord;
  const { a, row, site } = select(JSON.parse(await readCapture('permit')))
  const q = query(row),
    actual = c.request.multiValueQueryString
  if (
    !actual ||
    Object.keys(actual).length !== Object.keys(q).length ||
    Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
  )
    throw Error('Permit request mismatch')
  const issued = date(a.DATEISSUED)
  const kind = clean(a.PERMITTYPE),
    work = clean(a.CLASSWORK)
  const trade = {
    ELE: 'Electrical',
    MEC: 'MechanicalHVAC',
    PLU: 'Plumbing',
    GAS: 'GasInstallation',
    DEM: 'Demolition',
  }[a[number].split('-')[1]]
  const improvement_type =
    trade ||
    (work === 'DEMOLITION'
      ? 'Demolition'
      : clean(a.RESNONRES) === 'RES'
        ? 'ResidentialConstruction'
        : kind === 'CO'
          ? 'CommercialConstruction'
          : 'GeneralBuilding')
  const action = {
    NEW: 'New',
    ADDITION: 'Addition',
    ALTERATION: 'Alteration',
    DEMOLITION: 'Remove',
    REPAIR: 'Repair',
    REPLACEMENT: 'Replacement',
  }[work]
  // A certificate date does not by itself establish final inspection, closure or completion.
  const permit = {
    permit_number: a[number],
    permit_issue_date: issued,
    improvement_status: 'Permitted',
    improvement_type,
    improvement_action: action ?? null,
    completion_date: null,
    contractor_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('property_improvement', permit)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const property = {
    parcel_identifier: a.PARCELID,
    property_legal_description_text: null,
    property_type: kind === 'SFR' ? 'SingleFamily' : site.unit_identifier ? 'Unit' : 'LandParcel',
  }
  if (clean(a.RESNONRES) === 'RES') property.property_usage_type = 'Residential'
  if (clean(a[subdivision]) && !invalid.test(clean(a[subdivision])))
    property.subdivision = clean(a[subdivision])
  if (clean(a.ZONING) && !invalid.test(clean(a.ZONING))) property.zoning = clean(a.ZONING)
  if (work === 'NEW' && kind === 'SFR' && a[units] === 1) property.number_of_units = 1
  await emit('parcel', { parcel_identifier: a.PARCELID })
  await emit('property', property)
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  const name = clean(a.CONTRACTOR)
  if (
    /^[A-Z0-9][A-Z0-9 &'.-]+,? (?:LLC|INC|CORP|LLP|LTD|CONTRACTING|CONSTRUCTION|BUILDERS)\.?$/.test(
      name,
    ) &&
    !invalid.test(name)
  ) {
    await emit('company', { name: a.CONTRACTOR.trim(), sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await emit('file', { name: a[issuer] + ' issued permit ' + a[number], original_url })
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
