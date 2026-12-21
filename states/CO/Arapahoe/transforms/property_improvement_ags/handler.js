const endpoint = 'https://ags.auroragov.org/aurora/rest/services/OpenData/MapServer/44/query';
const numberPattern = /^\d{2}-\d{7}-\d{3}-\d{2}$/;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
function usable(feature) {
  // Aurora spans several counties. Only include permit points within this
  // interior Arapahoe County rectangle, leaving border areas unsupported.
  const { x, y } = feature.geometry ?? {};
  const p = feature.attributes;
  const line = p?.Address?.trim().toUpperCase();
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -104.84 &&
    x <= -104.5 &&
    y >= 39.57 &&
    y <= 39.735 &&
    p?.FolderGroupDesc === 'Building' &&
    Number.isSafeInteger(p.FolderRSN) &&
    p.FolderRSN > 0 &&
    typeof p.Permit_ === 'string' &&
    numberPattern.test(p.Permit_) &&
    Number.isSafeInteger(p.IssueDate) &&
    p.IssueDate > 0 &&
    line &&
    /^[1-9]\d*[A-Z]? [A-Z0-9 .'-]+(?:\s+#[ ]*[A-Z0-9-]+)?$/.test(line) &&
    !/\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|VACANT|TBD|UNAVAILABLE|UNDETERMINED|PENDING|NA|NOT ASSIGNED|NO (?:SITUS|ADDRESS)|PO BOX)\b/.test(
      line,
    )
  );
}
function selection(number, folder, issued) {
  const next = day(Date.parse(issued) + 86400000);
  return (
    "Permit_ = '" +
    number +
    "' AND FolderRSN = " +
    folder +
    " AND IssueDate >= DATE '" +
    issued +
    "' AND IssueDate < DATE '" +
    next +
    "'"
  );
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function address(site) {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();

  if (
    !suffix ||
    !parts.length ||
    !/[A-Z]/.test(parts.join(' ')) ||
    parts.some((v) => dir.test(v) || v.includes('#') || /^(?:STE|APT|UNIT)$/.test(v))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Arapahoe',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const { captures, request_identifier } = input.captures;
  const req = captures[0]?.request;
  const data = JSON.parse(await readCapture('permit'));
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.url !== endpoint ||
    req.method !== 'GET' ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    data.features?.length !== 1 ||
    !usable(data.features[0])
  )
    throw invalidSourceRecord;
  const p = data.features[0].attributes;
  const q = req.multiValueQueryString;
  if (
    request_identifier !== p.Permit_ ||
    q?.where?.length !== 1 ||
    q.where[0] !== selection(p.Permit_, String(p.FolderRSN), day(p.IssueDate)) ||
    q.outFields?.[0] !== '*' ||
    q.outSR?.[0] !== '4326' ||
    q.returnGeometry?.[0] !== 'true'
  )
    throw Error('Conflicting permit identity or issue date');
  const source = 'source_http_request';
  await writeJson(source, req);
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  async function entity(type, name, data) {
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, source);
  }
  await entity('normalized_address', 'normalized_address', address(p.Address));
  const key = 'property_improvement';
  const description = upper([p.SubDesc, p.FolderDescription].join(' '));
  const category = upper(p.SubDesc);
  if (
    /\b(?:MULTIPLE|VARIOUS|UNNAMED|UNADDRESSED|REDACTED|WITHHELD|NOT AVAILABLE|NO STREET|NOT APPLICABLE)\b/.test(
      upper(p.Address),
    )
  )
    throw invalidSourceRecord;
  const dwelling =
    p.FolderDesc === 'Permit from Residential Master' && p.SubDesc === 'Single-Family Detached';
  // The work category takes precedence over incidental references in comments
  // (for example an electrical license mentioned on a furnace permit).
  const types = [
    [/^ROOFING|\bREROOF\b/, 'Roofing'],
    [/^SOLAR PV/, 'Solar'],
    [/^MECHANICAL PERMIT/, 'MechanicalHVAC'],
    [/^PLUMBING PERMIT/, 'Plumbing'],
    [/^ELECTRICAL PERMIT/, 'Electrical'],
    [/^FENCE PERMIT/, 'Fencing'],
    [/^FIRE (?:PROTECTION|SPRINKLER|ALARM)|^HOOD SUPPRESSION/, 'FireProtectionSystem'],
    [/\bDEMOLITION\b/, 'Demolition'],
    [/\bADDITION\b/, 'BuildingAddition'],
    [/\bPOOL\b/, 'PoolSpaInstallation'],
    [/^(?:SINGLE[- ]FAMILY (?:DETACHED|DUPLEX)|MULTI-FAMILY BUILDING)$/, 'ResidentialConstruction'],
  ];
  const type = types.find(([pattern]) => pattern.test(category))?.[1] ?? 'GeneralBuilding';
  const permit = {
    permit_number: p.Permit_,
    permit_issue_date: day(p.IssueDate),
    improvement_type: type,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
    improvement_action:
      type === 'BuildingAddition'
        ? 'Addition'
        : type === 'Demolition'
          ? 'Remove'
          : dwelling
            ? 'New'
            : /REPLACE|T\/O .*REROOF/.test(description)
              ? 'Replacement'
              : /REPAIR/.test(description)
                ? 'Repair'
                : null,
  };
  if (p.InDate != null) {
    if (!Number.isSafeInteger(p.InDate) || p.InDate <= 0 || day(p.InDate) > day(p.IssueDate))
      throw Error('Conflicting permit dates');
    permit.application_received_date = day(p.InDate);
  }
  await entity('property_improvement', key, permit);
  await link('property_improvement_has_address', key, 'normalized_address');
  const capacities = [...description.matchAll(/\b(\d+(?:\.\d+)?) TONS? AC\b/g)];
  const tons = capacities.length === 1 ? capacities[0] : null;
  if (type === 'MechanicalHVAC' && tons) {
    await entity('utility', 'utility', {
      cooling_system_type: null,
      heating_system_type: null,
      public_utility_type: null,
      sewer_type: null,
      water_source_type: null,
      plumbing_system_type: null,
      plumbing_system_type_other_description: null,
      electrical_panel_capacity: null,
      electrical_wiring_type: null,
      hvac_condensing_unit_present: null,
      electrical_wiring_type_other_description: null,
      solar_panel_type: null,
      solar_panel_type_other_description: null,
      smart_home_features: null,
      smart_home_features_other_description: null,
      hvac_unit_condition: null,
      hvac_unit_issues: null,
      hvac_capacity_tons: Number(tons[1]),
    });
    await link('property_improvement_has_utility', key, 'utility');
  }
  if (dwelling) {
    await entity('structure', 'structure', {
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
      attachment_type: 'Detached',
    });
    await link('property_improvement_has_structure', key, 'structure');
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
