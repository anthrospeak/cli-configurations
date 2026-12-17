function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/\./g, '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APT|STE|#)\s*/, '') : null;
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

function positiveInteger(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function assessorProperty(parcel) {
  const legal = parcel.LegalDescription?.trim() || null;
  const property = {
    parcel_identifier: parcel.AIN,
    property_legal_description_text: legal,
    property_type: positiveInteger(parcel.SqftMain) ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (/family residence|apartment|residential/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && property.property_type === 'Building')
    property.build_status = 'Improved';
  if (parcel.ParcelType === 'Regular Fee Parcel') property.ownership_estate_type = 'FeeSimple';
  if (parcel.UseCode2ndDigit === 'Double, Duplex, or Two Units') property.structure_form = 'Duplex';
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
  if (/new/i.test(row.permit_type)) return 'New';
  if (/addition/i.test(row.permit_type)) return 'Addition';
  if (/demolition/i.test(row.permit_type)) return 'Remove';
  if (/re-?plaster|repair/i.test(row.work_desc)) return 'Repair';
  if (/replace|re-?roof/i.test(row.work_desc)) return 'Replacement';
  if (/alteration|remodel|revise/i.test(row.work_desc)) return 'Alteration';
  return null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find(c => c.name === 'permits');
  const ain = capture.request.multiValueQueryString.apn[0];
  const rows = JSON.parse(await readCapture('permits'));
  if (!/^\d{10}$/.test(ain) || rows.some(row => row.apn !== ain) ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('LADBS parcel identity mismatch');

  const permits = rows.filter(r => r.permit_nbr && r.issue_date && r.primary_address);
  permits.sort((a, b) => b.issue_date.localeCompare(a.issue_date) || b.permit_nbr.localeCompare(a.permit_nbr));
  if (!permits.length) throw Error('No issued permits with an address');
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  // The source may have a historical ZIP, a street range or a missing directional.
  // Use the assessor situs only after verifying both records identify this AIN.
  const detail = input.captures.captures.find(c => c.name === 'detail')?.request;
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  if (detail?.multiValueQueryString?.ain?.[0] !== ain || parcel?.AIN !== ain)
    throw Error('Assessor address does not match the source APN');
  const normalized = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  if (!normalized.street_number || !normalized.street_name) throw Error('Incomplete assessor situs');
  await writeJson('normalized_address', normalized);
  await writeJson('source_http_request_detail', detail);
  if (input.capture_documents?.detail)
    await link('source_http_request_has_source_document', 'source_http_request_detail', input.capture_documents.detail);
  await writeJson('property', assessorProperty(parcel));
  await link('property_has_source_http_request', 'property', 'source_http_request_detail');
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_detail');
  await writeJson('source_http_request', capture.request);
  if (input.capture_documents?.permits)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permits);
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_detail');

  const seen = new Set();
  for (const row of permits) {
    // LADBS can give a range such as "520-520 1/2". Only accept a
    // range when the assessor number is an endpoint on the same street.
    const source = address(row.primary_address.replace(/^(\d+-\d+) 1\/2\s+/, '$1 '));
    if (!source.street_number?.split('-').includes(normalized.street_number) ||
        source.street_name !== normalized.street_name ||
        source.street_suffix_type !== normalized.street_suffix_type ||
        source.unit_identifier !== normalized.unit_identifier ||
        ['street_pre_directional_text', 'street_post_directional_text'].some(
          key => source[key] && normalized[key] && source[key] !== normalized[key]))
      throw Error('Source street and assessor situs disagree');

    if (seen.has(row.permit_nbr)) continue;
    seen.add(row.permit_nbr);
    const primary = seen.size === 1;
    const name = primary ? 'property_improvement' : 'property_improvement_' + seen.size;
    const finaled = row.status_desc === 'Permit Finaled';
    const completed = finaled || /^CofO (Issued|Corrected)$/.test(row.status_desc);
    const status = completed ? 'Completed' : /cancel|revok/i.test(row.status_desc) ? 'Cancelled' :
      row.status_desc === 'Issued' ? 'Permitted' : null;
    const permit = {
      permit_number: row.permit_nbr, permit_required: true, permit_issue_date: row.issue_date.slice(0, 10),
      application_received_date: row.submitted_date?.slice(0, 10) || null,
      improvement_type: category(row), improvement_action: action(row), improvement_status: status,
      permit_close_date: finaled ? row.status_date?.slice(0, 10) || null : null,
      completion_date: null, contractor_type: null,
    };
    await writeJson(name, permit);
    await link('property_has_property_improvement', 'property', name);
    await link('property_improvement_has_source_http_request', name, 'source_http_request');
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
      const building = 'structure_' + seen.size;
      await writeJson(building, structure);
      await link('property_improvement_has_structure', name, building);
      await link('structure_has_source_http_request', building, 'source_http_request');
    }
  }
}
