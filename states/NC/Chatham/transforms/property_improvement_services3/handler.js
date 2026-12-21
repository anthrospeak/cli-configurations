const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{7}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Chatham',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const service =
  'https://services3.arcgis.com/YgrExeJfxG5F4At7/arcgis/rest/services/Commercial_and_Residential_Permits_WFL1/FeatureServer/'
const layers = [0, 2] // the other two layers are heatmap duplicates
const prefix = (layer) => (layer === 2 ? 'USER_' : '')
const dateField = (layer) => prefix(layer) + 'Permit_License_Issued_Date'
const numberField = (layer) => prefix(layer) + 'Record__'
const url = (layer) => service + layer + '/query'
function key(a, layer) {
  return {
    request_identifier: a[numberField(layer)],
    OBJECTID: a.OBJECTID,
    [dateField(layer)]: a[dateField(layer)],
  }
}
function identity(row) {
  const layer = Object.hasOwn(row || {}, dateField(2)) ? 2 : 0
  const issued = row?.[dateField(layer)],
    number = row?.request_identifier
  if (
    Object.keys(row || {})
      .sort()
      .join() !== ['OBJECTID', 'request_identifier', dateField(layer)].sort().join() ||
    typeof number !== 'string' ||
    !/^BP-\d{2,4}-\d+$/.test(number) ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    !Number.isSafeInteger(issued) ||
    issued < Date.UTC(2022, 0, 1) ||
    issued >= Date.UTC(2100, 0, 1)
  )
    throw invalidSourceRecord;
  return {
    layer,
    issued,
    number,
    where: 'OBJECTID=' + row.OBJECTID + ' AND ' + numberField(layer) + "='" + number + "'",
  }
}
// Chatham civil day, using US daylight saving boundaries since 2007.
// The hosted feature service stores UTC instants.
function localDate(t) {
  if (!Number.isSafeInteger(t) || t < Date.UTC(1901, 0, 1)) throw invalidSourceRecord;
  const y = new Date(t).getUTCFullYear()
  const sunday = (month, day, hour) =>
    Date.UTC(y, month, day + ((7 - new Date(Date.UTC(y, month, day)).getUTCDay()) % 7), hour)
  const offset = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - offset * 3600000).toISOString().slice(0, 10)
}
function permit(data, layer) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const get = (k) => a[prefix(layer) + k]
  const record = key(a, layer)
  const { issued, number } = identity(record)
  const address = /^([^,]+), ([^,]+), (?:NORTH CAROLINA|NC) (\d{5}(?:-\d{4})?)$/.exec(clean(get('Address')))
  if (
    !address ||
    !clean(get('Record_Type')).startsWith(layer === 2 ? 'RESIDENTIAL ' : 'COMMERCIAL ') ||
    !clean(get('Record_Type')).includes('PERMIT')
  )
    throw invalidSourceRecord;
  const site = street(...address.slice(1))
  // A geocoder match can rule out conflicts, but never supplies missing facts.
  if (layer === 0 && clean(a.Match_addr) && a.Status === 'M') {
    const geo = /^([^,]+), ([^,]+), (?:NC |NORTH CAROLINA )?(\d{5}(?:-\d{4})?)$/.exec(clean(a.Match_addr))
    if (!geo) throw Error('Unclear commercial permit match')
    const check = street(...geo.slice(1))
    for (const k of Object.keys(site)) {
      if (check[k] !== site[k] && (k !== 'plus_four_postal_code' || (check[k] && site[k])))
        throw invalidSourceRecord;
    }
  }
  const mbl = get('Mbl')
  if (mbl != null && (!Number.isSafeInteger(mbl) || mbl < 1 || mbl > 9999999))
    throw Error('Invalid permit parcel')
  const parcel = mbl ? String(mbl).padStart(7, '0') : null
  const submitted = get('Date_Submitted')
  if (submitted != null && (submitted > issued || !Number.isSafeInteger(submitted)))
    throw Error('Conflicting permit dates')
  const project = clean(get('Project_Type'))
  const status = clean(get('Record_Status'))
  const action = /ADDITION/.test(project)
    ? 'Addition'
    : /REPLACEMENT/.test(project)
      ? 'Replacement'
      : /\bNEW\b/.test(project)
        ? 'New'
        : /ALTERATION/.test(project)
          ? 'Alteration'
          : null
  const improvement = {
    permit_number: number,
    permit_issue_date: localDate(issued),
    application_received_date: submitted == null ? null : localDate(submitted),
    improvement_type:
      action === 'Addition'
        ? 'BuildingAddition'
        : layer === 2
          ? 'ResidentialConstruction'
          : 'CommercialConstruction',
    improvement_action: action,
    improvement_status:
      {
        COMPLETE: 'Completed',
        COMPLETED: 'Completed',
        ISSUED: 'Permitted',
        CANCELLED: 'Cancelled',
        VOID: 'Cancelled',
      }[status] || null,
    completion_date: null,
    contractor_type: null,
  }
  return { record, site, parcel, improvement, get, project }
}

function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

function structure(fields) {
  return {
    architectural_style_type: null,
    attachment_type: null,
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
    ...fields,
  }
}

async function mapPreparedRecord(helpers) {
  const { caps, put, link, finish } = context(helpers)
  const req = caps[0]?.request
  const layer = layers.find((i) => url(i) === req?.url)
  if (layer === undefined || caps[0].name !== 'permit' || req.method !== 'GET')
    throw invalidSourceRecord;
  const { record, site, parcel, improvement, get, project } = permit(
    JSON.parse(await helpers.readCapture('permit')),
    layer,
  )
  const { where, number } = identity(record)
  const q = req.multiValueQueryString
  if (
    q?.where?.length !== 1 ||
    q.where[0] !== where ||
    q.outFields?.[0] !== '*' ||
    helpers.input.captures.request_identifier !== number
  )
    throw invalidSourceRecord;
  const pi = 'property_improvement'
  await put(pi, improvement, 'permit')
  await put('normalized_address', site, 'permit')
  await link('property_improvement_has_address', pi, 'normalized_address')
  if (parcel) {
    await put('parcel', { parcel_identifier: parcel }, 'permit')
    await link('parcel_has_property_improvement', 'parcel', pi)
    const detached = project === 'DETACHED NEW SINGLE FAMILY DWELLING'
    const property = {
      parcel_identifier: parcel,
      property_legal_description_text: null,
      property_type: 'LandParcel',
    }
    // Total square footage is the permitted project area. Only the whole
    // building cases support reporting that field on the proposed building.
    if (detached || project === 'NEW BUILDING') {
      property.property_type = 'Building'
      property.property_usage_type = layer === 2 ? 'Residential' : 'Commercial'
      const area = get('Total_Square_Footage')
      if (Number.isFinite(area) && area >= 10) property.total_area = String(area)
      if (detached) {
        property.structure_form = 'SingleFamilyDetached'
        property.number_of_units = 1
        await put('structure', structure({ attachment_type: 'Detached' }), 'permit')
        await link('property_improvement_has_structure', pi, 'structure')
      }
    }
    await put('property', property, 'permit')
    await link('property_has_property_improvement', 'property', pi)
  }
  await put(
    'file',
    {
      name: 'Chatham building permit ' + number,
      document_type: 'BuildingPermit',
      original_url:
        req.url +
        '?where=' +
        encodeURIComponent(where).replace(/'/g, '%27') +
        '&outFields=%2A&returnGeometry=false&f=json',
    },
    'permit',
  )
  await link('property_improvement_has_file', pi, 'file')
  finish()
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
