const endpoint =
  'https://services2.arcgis.com/qvkbeam7Wirps6zC/arcgis/rest/services/bseed_building_permits/FeatureServer/0/query';
const clean = (s) => (s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' '));
function validStreet(name) {
  if (
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|NOT AVAILABLE|NO SITE|NO SITUS|UNDETERMINED|UNASSIGNED|UNNAMED|VACANT|NULL|NONE|TBD|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|N\/?A|LOT|UNIT|APT|SUITE|STE)\b|#/.test(
      name,
    )
  )
    throw invalidSourceRecord;
}
function postal(raw) {
  const zip = clean(raw);
  if (zip && !/^48\d{3}$/.test(zip)) throw Error('Invalid property ZIP');
  return zip || null;
}
function suffix(s) {
  if (!s) return null;
  const forms = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    COURT: 'CT',
    HIGHWAY: 'HWY',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    CIRCLE: 'CIR',
  };
  const v = forms[s] || s;
  return v[0] + v.slice(1).toLowerCase();
}
function site(number, name, dir, type, unit, city, zip) {
  validStreet(name);
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (dir && !/^(N|E|S|W|NE|NW|SE|SW)$/.test(dir)) ||
    (unit && !/^(?!UNKNOWN$|NULL$|NONE$|TBD$|NA$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MI',
    county_name: 'Wayne',
    city_name: city || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffix(type),
    unit_identifier: unit || null,
    postal_code: postal(zip),
    plus_four_postal_code: null,
    route_number: null,
  };
}

function address(r) {
  const number = clean(r.street_number),
    dir = clean(r.street_prefix),
    name = clean(r.street_name),
    unit = clean(r.unit_number);
  const base = [number, dir, name].filter(Boolean).join(' ');
  const printed = clean(r.address);
  if (!printed || !number || !name) throw Error('Missing property address components');
  const match = printed.match(/ (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/);
  if (match && unit && unit !== match[1]) throw invalidSourceRecord;
  const street = match ? printed.slice(0, match.index) : printed;
  let type = clean(r.street_type);
  // The roll has no separate suffix field. Accept only an explicit trailing street type.
  if (
    !type &&
    street.startsWith(base + ' ') &&
    /^(ST|AVE|BLVD|RD|LN|CT|DR|PL|TER|HWY|CIR|PKWY|WAY)$/.test(street.slice(base.length + 1))
  )
    type = street.slice(base.length + 1);
  if (street !== base && street !== base + ' ' + type) throw invalidSourceRecord;
  return site(number, name, dir, type, unit || match?.[1], null, r.zip_code);
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s;
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const manifest = input.captures;
  if (manifest.captures?.length !== 1 || manifest.captures[0].name !== 'record')
    throw invalidSourceRecord;
  const req = manifest.captures[0].request,
    q = req.multiValueQueryString;
  const d = JSON.parse(await readCapture('record'));
  if (
    req.method !== 'GET' ||
    req.url !== endpoint ||
    q?.where?.length !== 1 ||
    q.f?.[0] !== 'json' ||
    Object.values(q).some((v) => !Array.isArray(v) || v.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.returnGeometry?.[0] !== 'true' ||
    q.outSR?.[0] !== '4326' ||
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    d.features.length !== 1
  )
    throw invalidSourceRecord;
  const rows = d.features.map((f) => f.attributes),
    r = rows[0];
  const where = q.where[0];
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  }
  async function emit(type, value, tag = '') {
    const name = type + tag;
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_record');
    return name;
  }
  await writeJson('source_http_request_record', req);
  const original_url =
    endpoint +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/\*/g, '%2A').replace(/'/g, '%27'),
      )
      .join('&');

  const permit = r.record_id,
    issued = date(r.issued_date),
    submitted = r.submitted_date == null ? null : date(r.submitted_date);
  if (
    Object.keys(q).sort().join() !== 'f,orderByFields,outFields,outSR,returnGeometry,where' ||
    q.orderByFields[0] !== 'record_id ASC'
  )
    throw Error('Unexpected permit selectors');
  if (
    typeof permit !== 'string' ||
    !/^[A-Z][A-Z0-9-]{4,39}$/.test(permit) ||
    manifest.request_identifier !== permit ||
    where !== "issued_date='" + issued + "' AND record_id='" + permit + "'" ||
    (submitted && submitted > issued)
  )
    throw invalidSourceRecord;
  const addr = address(r);
  const kind = clean(r.permit_type),
    work = clean(r.work_description);
  const action =
    {
      ALTERATION: 'Alteration',
      'ALTER REVISION': 'Alteration',
      ADDITION: 'Addition',
      REPAIR: 'Repair',
      DEMOLITION: 'Remove',
      'NEW CONSTRUCTION': 'New',
    }[kind] || null;
  let type = permit.startsWith('RES') ? 'ResidentialConstruction' : 'GeneralBuilding';
  if (kind === 'ADDITION') type = 'BuildingAddition';
  else if (kind === 'DEMOLITION') type = 'Demolition';
  else if (
    /\b(?:REPLACE|REPLACING|REMOVE AND REPLACE|REPAIR|INSTALL) (?:THE |EXISTING |NEW )?ROOF\b|\b(?:RE-?ROOF|ROOFING|ROOF REPLACEMENT)\b/.test(
      work,
    )
  )
    type = 'Roofing';
  const improvement = {
    permit_number: permit,
    permit_issue_date: issued,
    application_received_date: submitted,
    improvement_status: 'Permitted',
    improvement_action: action,
    improvement_type: type,
    completion_date: null,
    contractor_type: null,
  };
  if (r.amt_permit_cost != null) {
    if (!Number.isFinite(r.amt_permit_cost) || r.amt_permit_cost < 0)
      throw Error('Invalid permit cost');
    improvement.fee = r.amt_permit_cost;
  }
  await emit('normalized_address', addr);
  await emit('property_improvement', improvement);
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  if (r.num_stories != null && r.num_stories !== 0) {
    if (!Number.isFinite(r.num_stories) || r.num_stories < 0) throw Error('Invalid story count');
    await emit('structure', {
      number_of_stories: r.num_stories,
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
    });
    await link('property_improvement_has_structure', 'property_improvement', 'structure');
  }
  if (r.parcel_id != null) {
    const id = r.parcel_id;
    if (typeof id !== 'string' || !/^(?=.*[1-9])[0-9][A-Za-z0-9.-]{4,34}$/.test(id))
      throw invalidSourceRecord;
    const property = {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    };
    if (r.zoning_designation?.trim()) property.zoning = r.zoning_designation.trim();
    if (Number.isInteger(r.num_units) && r.num_units > 0 && r.has_change_in_units === 'No')
      property.number_of_units = r.num_units;
    if (r.current_use_type === 'One Family') {
      property.property_type = 'SingleFamily';
      property.property_usage_type = 'Residential';
    }
    await emit('parcel', { parcel_identifier: id });
    await emit('property', property);
    await link('property_has_property_improvement', 'property', 'property_improvement');
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  }
  await emit('file', { name: 'Detroit building permit ' + permit, original_url });
  await link('property_improvement_has_file', 'property_improvement', 'file');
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
