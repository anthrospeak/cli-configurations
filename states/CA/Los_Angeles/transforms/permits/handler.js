function address(street, city, zip) {
  if (typeof street !== 'string' || (city != null && typeof city !== 'string')) return null;
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) return null;
  if (parts.length > 1) {
    parts[0] = abbreviations[parts[0]] || parts[0];
    const last = parts.length - 1;
    parts[last] = abbreviations[parts[last]] || parts[last];
  }
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function category(row) {
  const type = row.permit_type || '';
  if (/solar/i.test(type) || row.solar === 'Y') return 'Solar';
  if (/re-?roof|roofing/i.test(row.work_desc)) return 'Roofing';
  if (/replace\b.*\b(?:windows?|doors?)\b/i.test(row.work_desc)) return 'ExteriorOpeningsAndFinishes';
  if (/pool|spa\b/i.test(type)) return 'PoolSpaInstallation';
  if (/addition/i.test(type)) return 'BuildingAddition';
  if (/demolition/i.test(type)) return 'Demolition';
  if (/plumb/i.test(type)) return 'Plumbing';
  if (/electrical/i.test(type)) return 'Electrical';
  if (/mechanical|hvac/i.test(type)) return 'MechanicalHVAC';
  if (/fire sprinkler/i.test(type)) return 'FireProtectionSystem';
  if (/grading/i.test(type)) return 'SiteDevelopment';
  return row.permit_group === 'Building' ? 'GeneralBuilding' : null;
}

function action(row) {
  if (/\bnew\b/i.test(row.permit_type)) return 'New';
  if (/addition/i.test(row.permit_type)) return 'Addition';
  if (/demolition/i.test(row.permit_type)) return 'Remove';
  if (/re-?plaster|repair/i.test(row.work_desc)) return 'Repair';
  if (/replace|re-?roof/i.test(row.work_desc)) return 'Replacement';
  if (/alteration|remodel|revise/i.test(row.work_desc)) return 'Alteration';
  return null;
}

function day(value) {
  if (typeof value !== 'string') return null;
  const iso = /^(\d{4}-\d\d-\d\d)(?:T\d\d:\d\d:\d\d(?:\.\d+)?Z?)?$/.exec(value)?.[1];
  if (!iso || !Number.isFinite(Date.parse(value)) || !new Date(iso).toISOString().startsWith(iso))
    return null;
  return iso;
}

function parseCapture(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const { captures, request_identifier: number } = input.captures;
  const capture = captures[0];
  const request = capture?.request;
  const dataset = /^permit-(pi9x-tg5x|dyxf-7hc4|e67z-kt2n)$/.exec(capture?.name)?.[1];
  const query = request?.multiValueQueryString?.permit_nbr;
  if (captures.length !== 1 || !dataset || request?.method !== 'GET' ||
      request.url !== 'https://data.lacity.org/resource/' + dataset + '.json' ||
      !/^\d{5}-\d{5}-\d{5}$/.test(number) || !Array.isArray(query) || query.length !== 1 || query[0] !== number)
    return reject('INVALID_PERMIT_REQUEST');
  const rows = parseCapture(await readCapture(capture.name));
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.permit_nbr !== number)
    return reject('INVALID_PERMIT_RECORD');
  const row = rows[0];
  const issued = day(row.issue_date);
  const submitted = day(row.submitted_date);
  const statusDate = day(row.status_date);
  if (!issued || (row.submitted_date && (!submitted || submitted > issued)) ||
      (row.status_date && (!statusDate || (row.status_desc === 'Permit Finaled' && statusDate < issued))))
    return reject('INVALID_PERMIT_DATES');
  // LADBS gives a primary street and ZIP. Planning districts do not establish a postal city.
  const normalized = address(row.primary_address, null, row.zip_code);
  if (!normalized || !/^[1-9]\d*[A-Z]?$/.test(normalized.street_number || '') ||
      !normalized.street_name || !/[A-Z]/.test(normalized.street_name) ||
      /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|VACANT|NO ADDRESS|TBD)\b|[\/#]/.test(normalized.street_name) ||
      (normalized.unit_identifier && (!/^[A-Z0-9-]+$/.test(normalized.unit_identifier) ||
        /^(?:UNKNOWN|NONE|TBD)$/.test(normalized.unit_identifier))))
    return reject('INVALID_PERMIT_ADDRESS');
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  const name = 'property_improvement';
  const source = 'source_http_request';
  await writeJson(source, request);
  const document = input.capture_documents?.[capture.name];
  if (document) await link('source_http_request_has_source_document', source, document);
  await writeJson('normalized_address', normalized);
  await link('normalized_address_has_source_http_request', 'normalized_address', source);
  const finaled = row.status_desc === 'Permit Finaled';
  const status = finaled ? 'Completed' : /cancel|revok/i.test(row.status_desc) ? 'Cancelled' :
    row.status_desc === 'Issued' ? 'Permitted' : null;
  const permit = {
    permit_number: row.permit_nbr, permit_issue_date: issued,
    application_received_date: submitted,
    improvement_type: category(row), improvement_action: action(row), improvement_status: status,
    permit_close_date: finaled ? statusDate : null,
    completion_date: null, contractor_type: null,
  };
  await writeJson(name, permit);
  const parcel = row.apn;
  await link('property_improvement_has_source_http_request', name, source);
  await link('property_improvement_has_address', name, 'normalized_address');
  if (typeof parcel === 'string' && /^\d{10}$/.test(parcel)) {
    await writeJson('parcel', { parcel_identifier: parcel });
    await link('parcel_has_property_improvement', 'parcel', name);
    await link('parcel_has_source_http_request', 'parcel', source);
  }
  // Scope construction facts to the work described by this permit.
  const stories = /\b(\d+)[- ]story dwelling\b/i.exec(row.work_desc)?.[1];
  const composition = /composition shingles/i.test(row.work_desc);
  if (stories || composition) {
    const structure = {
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
    };
    if (stories) structure.number_of_stories = Number(stories);
    if (composition) structure.roof_material_type = 'Composition';
    const building = 'structure';
    await writeJson(building, structure);
    await link('property_improvement_has_structure', name, building);
    await link('structure_has_source_http_request', building, source);
  }
}
