// Lubbock Economic Development Alliance, City of Lubbock building permits.
const url = 'https://lubbock-eda.github.io/city-permits-map/permits.geojson'
const pattern = /^(?:COMM|RES)-\d{6}-\d{4}$/
function day(x) {
  if (
    typeof x !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(x) ||
    new Date(x).toISOString().slice(0, 10) !== x
  )
    throw invalidSourceRecord;
  return x
}
function read(data) {
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.length)
    throw invalidSourceRecord;
  const index = new Map()
  for (const f of data.features) {
    const a = f.properties
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a?.issued)
    if (!m || +m[3] !== a.year || !pattern.test(a.permit) || index.has(a.permit))
      throw invalidSourceRecord;
    const issued = day([m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-'))
    index.set(a.permit, { a, issued })
  }
  return index
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:NONE|UNK|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|INVALID|VACANT|UNDEVELOPED|UNDETERMINED|TBD|TBA|TEST|PENDING|NULL|REDACTED|CONFIDENTIAL|MISSING|VARIOUS|MULTIPLE|UNLISTED|UNLOCATED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO (?:NAME|SITE|ADDRESS|STREET)|NA|N A|X+)\b/
function site(line, city, zip, separate = '') {
  const text = clean(line).replace(/\.(?= |$)/g, '')
  const marker = /(?:^|,? )(?:# ?|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(text)?.[1]
  const other = clean(separate)
  const unit = /^(?:# ?|(?:UNIT|APT|STE|SUITE) #?)?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(other)?.[1]
  if (
    (other && !unit) ||
    (inline && unit && inline !== unit) ||
    /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit || inline)
  )
    throw invalidSourceRecord;
  const street = text.replace(marker, '')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (ST|AVE|DR|RD|PL|LN|CT|CIR|BLVD|PKWY|TRL|WAY|HWY|LOOP|TER|CV|PASS|RUN|SQ))?(?: ([NS][EW]?|[EW]))?$/.exec(
      street,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    [text, other, city].some((v) => placeholder.test(v.replaceAll('.', ''))) ||
    !/[A-Z]/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^79\d{3}(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid property address')
  const [, number, pre, name, type, post] = m
  const route = /^(?:CR|COUNTY ROAD|FM|US HWY|HWY|STATE HIGHWAY|SL|LOOP) ([1-9]\d*[A-Z]?)$/.exec(name)
  const avenue = /^(?:AVENUE|AVE) [A-Z]{1,2}$/.test(name)
  if (
    (!type && !route && !avenue) ||
    (!avenue &&
      /\b(?:UNIT|STE|SUITE|LOT|BLDG|APT|BOX|[NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST|ST|AVE|RD|DR|PL)\b/.test(
        name,
      ))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre?.length > 2 ? pre[0] : pre || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || inline || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: route?.[1] || null,
    state_code: 'TX',
    country_code: 'US',
    county_name: 'Lubbock',
  }
}
function improvement(a, issued) {
  const status = { Issued: 'Permitted', Completed: 'Completed', Hold: 'OnHold', Canceled: 'Cancelled' }
  if (!Object.hasOwn(status, a.status) || !['Residential', 'Commercial'].includes(a.sector))
    throw Error('Unknown permit status or sector')
  const scope = clean(a.desc)
  const kind = a.category
  const type =
    kind === 'Addition'
      ? 'BuildingAddition'
      : kind.startsWith('Flatwork') || kind === 'Foundation'
        ? 'SiteDevelopment'
        : kind === 'Move-in'
          ? 'StructureMove'
          : kind === 'Manufactured Home'
            ? 'MobileHomeRV'
            : ['Investigative', 'Detached Accessory Building'].includes(kind)
              ? 'GeneralBuilding'
              : /\bWINDOW REPLACEMENT\b/.test(scope)
                ? 'ExteriorOpeningsAndFinishes'
                : a.sector === 'Residential'
                  ? 'ResidentialConstruction'
                  : 'CommercialConstruction'
  const action =
    kind === 'Addition'
      ? 'Addition'
      : /\bREPLAC(?:E|EMENT|ING)\b/.test(scope)
        ? 'Replacement'
        : a.group === 'New Construction'
          ? 'New'
          : ['Alterations', 'Tenant Finish Out'].includes(kind)
            ? 'Alteration'
            : null
  return {
    permit_number: a.permit,
    permit_issue_date: issued,
    improvement_action: action,
    improvement_type: type,
    improvement_status: status[a.status],
    completion_date: null,
    contractor_type: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures
  const m = /^((?:comm|res)-\d{6}-\d{4})-(\d{4}-\d\d-\d\d)$/.exec(c?.name)
  if (
    rest.length ||
    !m ||
    c.request?.method !== 'GET' ||
    c.request.url !== url ||
    Object.keys(c.request).length !== 2 ||
    !input.capture_documents[c.name]
  )
    throw Error('Missing permit report')
  const row = read(JSON.parse(await readCapture(c.name))).get(m[1].toUpperCase())
  if (!row || row.issued !== m[2]) throw invalidSourceRecord;
  const { a, issued } = row
  if (!/^R[1-9]\d{0,8}$/.test(a.parcel) || !/^794\d\d$/.test(a.zip))
    throw invalidSourceRecord;
  // This publisher prints street and ZIP only. Do not infer a city.
  const address = site(a.address, '', a.zip)
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + type, type, from, to })
  async function emit(type, fields) {
    await writeJson(type, fields)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  await emit('property_improvement', improvement(a, issued))
  await emit('normalized_address', address)
  await emit('parcel', { parcel_identifier: a.parcel })
  await emit('file', {
    name: 'Lubbock EDA building permit ' + a.permit,
    original_url: url,
    document_type: 'BuildingPermit',
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
