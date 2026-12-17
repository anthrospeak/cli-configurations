function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) throw Error('Incomplete address unit');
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

function assessor(input, parcel) {
  const requests = input.captures.captures.filter(c => c.name === 'detail');
  const request = requests[0]?.request;
  const ain = parcel?.AIN;
  const query = request?.multiValueQueryString?.ain;
  if (requests.length !== 1 || request?.method !== 'GET' ||
      request.url !== 'https://portal.assessor.lacounty.gov/api/parceldetail' ||
      typeof ain !== 'string' || !/^\d{10}$/.test(ain) || !Array.isArray(query) ||
      query.length !== 1 || query[0] !== ain ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Assessor parcel identity mismatch');
  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  if (!situs.street_number || /^0+(?:-|$)/.test(situs.street_number) || !situs.street_name ||
      !/[A-Z]/.test(situs.street_name) || /^(?:UNKNOWN|NONE|NULL|N\/A|UNASSIGNED|VACANT|NO (?:SITUS|ADDRESS))$/.test(situs.street_name) ||
      !situs.city_name || !/\sCA$/i.test(parcel.SitusCity.trim()) ||
      (situs.unit_identifier && /^(?:UNKNOWN|N\/A|NONE)$/.test(situs.unit_identifier)))
    throw Error('Incomplete assessor situs');
  return situs;
}

function positiveInteger(value) {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function assessorProperty(parcel) {
  const legal = parcel.LegalDescription?.trim() || null;
  // The assessor identifies a parcel directly. Only classify a building
  // when the data includes measured building area.
  const building = positiveInteger(parcel.SqftMain);
  if (!building && !positiveInteger(parcel.SqftLot) && !/vacant land/i.test(parcel.UseType))
    throw Error('Missing building and land evidence');
  const property = {
    parcel_identifier: parcel.AIN,
    property_legal_description_text: legal,
    property_type: building ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (parcel.UseCode1stDigit === 'Residential' || /family residence|apartment/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && property.property_type === 'Building')
    property.build_status = 'Improved';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  return property;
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
  const iso = /^(\d{4}-\d\d-\d\d)(?:T\d\d:\d\d:\d\d(?:\.\d+)?Z?)?$/.exec(value)?.[1];
  if (!iso || !Number.isFinite(Date.parse(value)) || !new Date(iso).toISOString().startsWith(iso))
    throw Error('Invalid LADBS date');
  return iso;
}

function sameStreet(raw, normalized, directions) {
  // A range ending in a half-number includes the first whole endpoint,
  // not the whole number at the other end.
  const source = address(raw.replace(/^(\d+)-\d+ 1\/2\s+/, '$1 '));
  // Missing assessor direction must not hide conflicting permit directions.
  for (const key of ['street_pre_directional_text', 'street_post_directional_text']) {
    if (!source[key]) continue;
    if (directions[key] && source[key] !== directions[key]) return false;
    directions[key] = source[key];
  }
  return source.street_number?.split('-').includes(normalized.street_number) &&
    source.street_name === normalized.street_name && source.street_suffix_type === normalized.street_suffix_type &&
    source.unit_identifier === normalized.unit_identifier;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  const normalized = assessor(input, parcel);
  const ain = parcel.AIN;
  if (input.captures.request_identifier && input.captures.request_identifier !== ain)
    throw Error('LADBS selector disagrees with assessor');
  const detail = input.captures.captures.find(c => c.name === 'detail').request;
  const captures = input.captures.captures.filter(c => /^permits(?:-|$)/.test(c.name));
  const directions = { ...normalized };
  const records = new Map();
  const sources = new Map();
  for (const capture of captures) {
    const req = capture.request;
    const dataset = /^https:\/\/data\.lacity\.org\/resource\/(pi9x-tg5x|dyxf-7hc4|e67z-kt2n)\.json$/.exec(req.url)?.[1];
    const query = req.multiValueQueryString?.apn;
    if (req.method !== 'GET' || !dataset || sources.has(capture.name) ||
        (capture.name !== 'permits' && capture.name !== 'permits-' + dataset) ||
        !Array.isArray(query) || query.length !== 1 || query[0] !== ain)
      throw Error('Invalid LADBS request');
    const name = 'source_http_request_permits_' + (sources.size + 1);
    sources.set(capture.name, name);
    const rows = JSON.parse(await readCapture(capture.name));
    if (!Array.isArray(rows) || rows.length > 10000) throw Error('Invalid LADBS response');
    for (const row of rows) {
      if (row.apn !== ain) throw Error('LADBS parcel mismatch');
      if (!row.primary_address || !sameStreet(row.primary_address, normalized, directions))
        throw Error('Missing or conflicting LADBS street or unit');
      if (!/^\d{5}-\d{5}-\d{5}$/.test(row.permit_nbr)) throw Error('Invalid LADBS permit number');
      const issued = day(row.issue_date);
      if ((row.submitted_date && day(row.submitted_date) > issued) ||
          (row.status_desc === 'Permit Finaled' && row.status_date && day(row.status_date) < issued))
        throw Error('Inconsistent LADBS dates');
      const prior = records.get(row.permit_nbr);
      if (prior && JSON.stringify(prior.row) !== JSON.stringify(row)) throw Error('Conflicting permit rows');
      records.set(row.permit_nbr, { row, source: name });
    }
  }
  const permits = [...records.values()].sort(({ row: a }, { row: b }) =>
    b.issue_date.localeCompare(a.issue_date) || b.permit_nbr.localeCompare(a.permit_nbr));
  if (!permits.length) throw Error('No issued permits with an address');
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  const property = assessorProperty(parcel);
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  await writeJson('normalized_address', normalized);
  await writeJson('source_http_request_detail', detail);
  if (input.capture_documents?.detail)
    await link('source_http_request_has_source_document', 'source_http_request_detail', input.capture_documents.detail);
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', 'source_http_request_detail');
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_detail');
  for (const capture of captures) {
    const source = sources.get(capture.name);
    await writeJson(source, capture.request);
    if (input.capture_documents?.[capture.name])
      await link('source_http_request_has_source_document', source, input.capture_documents[capture.name]);
  }
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_detail');

  for (const [i, { row, source }] of permits.entries()) {
    const primary = i === 0;
    const name = primary ? 'property_improvement' : 'property_improvement_' + (i + 1);
    const finaled = row.status_desc === 'Permit Finaled';
    const status = finaled ? 'Completed' : /cancel|revok/i.test(row.status_desc) ? 'Cancelled' :
      row.status_desc === 'Issued' ? 'Permitted' : null;
    const permit = {
      permit_number: row.permit_nbr, permit_issue_date: row.issue_date.slice(0, 10),
      application_received_date: row.submitted_date?.slice(0, 10) || null,
      improvement_type: category(row), improvement_action: action(row), improvement_status: status,
      permit_close_date: finaled ? row.status_date?.slice(0, 10) || null : null,
      completion_date: null, contractor_type: null,
    };
    await writeJson(name, permit);
    await link('property_has_property_improvement', 'property', name);
    await link('property_improvement_has_source_http_request', name, source);
    if (primary) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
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
      const building = 'structure_' + (i + 1);
      await writeJson(building, structure);
      await link('property_improvement_has_structure', name, building);
      await link('structure_has_source_http_request', building, source);
    }
  }
}
