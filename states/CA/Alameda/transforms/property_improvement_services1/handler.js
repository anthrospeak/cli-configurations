const url =
  'https://services1.arcgis.com/IYiCpZoSIq9lAxi8/arcgis/rest/services/New_Building_Permits_Jan15_May21/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function site(r) {
  const number = clean(r.StreetNumber),
    name = clean(r.StreetName)
  const type = clean(r.StreetType) === 'NULL' ? '' : clean(r.StreetType)
  const line = [number, name, type].filter(Boolean).join(' ')
  const full = clean(r.FullAddress)
  const match = /^(.+), ([A-Z '-]+), CA (9\d{4})$/.exec(full)
  if (
    !match ||
    match[1] !== line ||
    match[2] !== 'BERKELEY' ||
    match[3] === '99999' ||
    !/^[1-9]\d*$/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:UNK|UNKNOWN|UNNAMED|N\/?A|NULL|NONE|NO ADDRESS|VACANT|TBD|UNASSIGNED)$/.test(name) ||
    /#|\b(?:UNIT|APT|SUITE|STE)\b/.test(name) ||
    (type && !/^(?:AVE|BLVD|DR|LN|PL|RD|ST|WAY)$/.test(type))
  )
    throw invalidSourceRecord;
  // Never fill address components from a geocoding candidate.
  const geocode = clean(r.Match_addr).replace(', CALIFORNIA, ', ', CA ')
  if (geocode && geocode !== full) throw Error('Conflicting geocoder address')
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: match[2],
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: match[3],
    plus_four_postal_code: null,
  }
}
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid Berkeley permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function improvement(r) {
  const status = clean(r.RecordStatus)
  if (
    clean(r.Issuance_Status) !== 'ISSUED' ||
    !['ISSUED', 'FINALED', 'CLOSED COMPLETE'].includes(status) ||
    clean(r.Work_Type) !== 'NEW' ||
    !['RESIDENTIAL', 'MIXED USE'].includes(clean(r.SubType))
  )
    throw Error('Unsupported permit record')
  const issued = day(r.Issuance_Date)
  const value = {
    permit_number: r.PermitNumber,
    application_received_date: day(r.ApplicationDate),
    permit_issue_date: issued,
    improvement_action: 'New',
    improvement_type:
      clean(r.SubType) === 'RESIDENTIAL' ? 'ResidentialConstruction' : 'GeneralBuilding',
    improvement_status: status === 'ISSUED' ? 'Permitted' : 'Completed',
    contractor_type: null,
    completion_date: null,
  }
  if (value.application_received_date > issued) throw Error('Application after issuance')
  // StatusDate is an Excel serial in this archive. Only an explicit closed
  // status identifies a closure. A status change is not an inspection date.
  if (status === 'CLOSED COMPLETE' && /^\d{5}$/.test(clean(r.StatusDate))) {
    const closed = day((Number(r.StatusDate) - 25569) * 86400000)
    if (closed < issued) throw Error('Closure before issuance')
    value.permit_close_date = closed
  }
  return value
}
function structure(r) {
  const detached = clean(r.Detached)
  const described =
    /\b(?:NEW|BUILD NEW [^.;]*,|CONSTRUCT NEW) DETACHED (?:GARAGE|ADU|ACCESSORY DWELLING UNIT)\b/.test(
      clean(r.WorkDescription),
    )
  if (described && detached === 'NO') throw Error('Conflicting attachment type')
  const stories = r.Number_of_Stories
  if (stories != null && (!Number.isFinite(stories) || stories < 0)) throw Error('Invalid stories')
  if (!stories && detached !== 'YES' && !described) return null
  return {
    architectural_style_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
    attachment_type: detached === 'YES' || described ? 'Detached' : null,
    number_of_stories: stories || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  const key = /^ObjectID=([1-9]\d{0,9}) AND PermitNumber='(B\d{4}-\d{5}(?:-[A-Z0-9]+)?)'$/.exec(
    q.where[0],
  )
  const data = JSON.parse(await readCapture('permit'))
  if (
    request.method !== 'GET' ||
    request.url !== url ||
    q.where.length !== 1 ||
    !key ||
    q.outFields.length !== 1 ||
    q.outFields[0] !== '*' ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    String(r.ObjectID) !== key[1] ||
    r.PermitNumber !== key[2] ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== key[1])
  )
    throw invalidSourceRecord;
  const parcel = r.Parcel_Number
  if (typeof parcel !== 'string' || !/^\d{3}[ A-Z]\d{9}$/.test(parcel) || !/[1-9]/.test(parcel))
    throw invalidSourceRecord;
  const address = site(r),
    permit = improvement(r),
    building = structure(r)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', address)
  await emit('property_improvement', permit)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: parcel })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  const property = {
    parcel_identifier: parcel,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(r.SubType) === 'RESIDENTIAL') property.property_usage_type = 'Residential'
  await emit('property', property)
  await link('property_has_property_improvement', 'property', 'property_improvement')
  if (building) {
    await emit('structure', building)
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
  }
  await emit('file', {
    name: 'Berkeley building permit ' + r.PermitNumber,
    document_type: 'BuildingPermit',
    original_url:
      url +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&orderByFields=ObjectID%20ASC&returnGeometry=true&f=json',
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
