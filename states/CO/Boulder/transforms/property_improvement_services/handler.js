const url =
  'https://services.arcgis.com/ePKBjXrBZ2vEEgWd/arcgis/rest/services/Construction_Permits/FeatureServer/0/query';
const day = (d) =>
  typeof d === 'string' &&
  /^(?:19|20)\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
function listed(row) {
  if (
    typeof row.PermitID !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.PermitID) ||
    typeof row.PermitNum !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.-]{2,50}$/i.test(row.PermitNum) ||
    !day(row.IssuedDate)
  )
    throw invalidSourceRecord;
  return { request_identifier: row.PermitID, permit_number: row.PermitNum, issued: row.IssuedDate };
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes);
}
function clause(r) {
  return (
    "PermitID='" +
    r.request_identifier +
    "' AND PermitNum='" +
    r.permit_number +
    "' AND IssuedDate='" +
    r.issued +
    "'"
  );
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (x) => clean(x).toUpperCase();
function siteOf(r) {
  const line = upper(r.OriginalAddress),
    city = upper(r.OriginalCity),
    zip = clean(r.OriginalZip);
  const parsed = line.match(
    /^([1-9]\d*) (?:(N|S|[NS]?[EW]) )?([A-Z0-9.'-]+(?: [A-Z0-9.'-]+)*) (AVE|ST|RD|LN|WAY|CIR|CT|PL|DR|BLVD|PKWY|TER|HWY|TRL|LOOP|SQ|PLZ|PT|WALK|PATH|PASS|RUN|ALY)(?: (?:# ?|(?:APT|STE|SUITE|UNIT) )?([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
  );
  const broadway = line.match(
    /^([1-9]\d*) (BROADWAY)(?: (?:# ?|(?:APT|STE|SUITE|UNIT) )?([A-Z0-9-]+))?$/,
  );
  if (!parsed && !broadway) throw Error('Unsupported or incomplete permit street');
  const [, street_number, pre, street_name, suffix, unit] = parsed || [
    null,
    broadway[1],
    null,
    broadway[2],
    null,
    broadway[3],
  ];
  if (
    upper(r.OriginalState) !== 'CO' ||
    /^(?:NA|UNK|TBA)$/.test(city) ||
    (city && !/^[A-Z .'-]+$/.test(city)) ||
    (zip && !/^(?!00000)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NONE|UNKNOWN|UNAVAILABLE|UNNAMED|NO ADDRESS|NULL|NOT ASSIGNED|UNASSIGNED|VACANT|TBD|UNDETERMINED)\b/.test(
      line + ' ' + city,
    ) ||
    /\b(?:UNIT|LOT|APT|STE|SUITE|SPACE)\b/.test(street_name) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPACE|LOT|NA)$/.test(unit))
  )
    throw invalidSourceRecord;
  const description = upper(r.Description);
  if (/\b(?:BOTH|TWO|MULTIPLE|ALL|\d+) (?:CONDO )?UNITS\b/.test(description))
    throw Error('Multiple units in permit scope');
  for (const match of description.matchAll(/\b(?:UNIT|SUITE|APT)\s*#?\s+(\d+[A-Z]?)\b/g)) {
    if (match[1] !== unit) throw invalidSourceRecord;
  }
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Boulder',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
    street_number,
    street_pre_directional_text: pre || null,
    street_name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: null,
  };
}
function improvement(r) {
  const type = clean(r.PermitType),
    work = clean(r.PermitWorkType),
    status = upper(r.StatusCurrent),
    desc = upper(r.Description);
  const closed = !!r.CompletedDate;
  if (
    (r.AppliedDate && (!day(r.AppliedDate) || r.AppliedDate > r.IssuedDate)) ||
    (closed && (!day(r.CompletedDate) || r.CompletedDate < r.IssuedDate))
  )
    throw Error('Inconsistent permit dates');
  const cancelled = /^(?:VOID|VOIDED|CANCELLED|CANCELED|REVOKED|WITHDRAWN|EXPIRED)$/.test(status);
  const finished =
    /^(?:LETTER OF COMPLETION|CERTIFICATE OF OCCUPANCY|FINAL(?:ED)?|COMPLETED?|CLOSED)$/.test(
      status,
    );
  if (!cancelled && /^VOID\b/.test(desc)) throw Error('Conflicting permit status');
  let improvement_status = cancelled
    ? 'Cancelled'
    : finished && closed
      ? 'Completed'
      : status === 'ON HOLD'
        ? 'OnHold'
        : status === 'IN PROGRESS'
          ? 'InProgress'
          : /^(?:ISSUED|PERMIT ISSUED|ACTIVE)$/.test(status)
            ? 'Permitted'
            : null;
  let improvement_type =
    {
      'Electrical Permit': 'Electrical',
      'Mechanical Permit': 'MechanicalHVAC',
      'Plumbing Permit': 'Plumbing',
      'Roofing Replacement Permit': 'Roofing',
      'Siding Replacement Permit': 'ExteriorOpeningsAndFinishes',
      'Right-of-Way Permit': 'RightOfWayPermit',
      'Utility Permit': 'UtilitiesConnection',
      'Demolition Permit': 'Demolition',
      'Fence and Wall Permit': 'Fencing',
      'Fire Suppression Systems Permit': 'FireProtectionSystem',
      'Structure Moving Permit': 'StructureMove',
      'Grading Permit': 'SiteDevelopment',
      'Mobile Home Permit': 'MobileHomeRV',
    }[type] ?? null;
  if (type.startsWith('Building Permit'))
    improvement_type = /^Addition/.test(work)
      ? 'BuildingAddition'
      : /Single Family|Multifamily|Townhome/.test(type)
        ? 'ResidentialConstruction'
        : 'GeneralBuilding';
  if (
    (type === 'Electrical Permit' || type === 'Mechanical Permit') &&
    /\b(?:SOLAR|PHOTOVOLTAIC)\b/.test(desc) &&
    (Number(r.PhotovoltaicKilowatt) > 0 || Number(r.EstSolarCost) > 0)
  )
    improvement_type = 'Solar';
  const improvement_action = [
    'New',
    'Replacement',
    'Repair',
    'Alteration',
    'Addition',
    'Remove',
  ].includes(work)
    ? work
    : /Replacement Permit$/.test(type) || /\bREPLACE(?:MENT)?\b/.test(desc)
      ? 'Replacement'
      : /^Addition/.test(work)
        ? 'Addition'
        : null;
  const trade = upper(r.ContractorTrade);
  const contractor_type =
    trade === 'CONTRACTOR: GENERAL'
      ? 'GeneralContractor'
      : /^CONTRACTOR: (?:ELECTRICAL|MECHANICAL|ROOFING|PLUMBING|FIRE SUPPRESSION)$/.test(trade)
        ? 'Specialist'
        : null;
  return {
    permit_number: r.PermitNum,
    permit_issue_date: r.IssuedDate,
    application_received_date: r.AppliedDate || null,
    improvement_status,
    improvement_type,
    improvement_action,
    completion_date: improvement_status === 'Completed' ? r.CompletedDate : null,
    permit_close_date: r.CompletedDate || null,
    contractor_type,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, value, ...sources) {
    await writeJson(name, value);
    for (const source of sources)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + source,
      );
  }

  const captures = input.captures.captures;
  const req = captures[0]?.request;
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    req.multiValueQueryString?.outFields?.join() !== '*'
  )
    throw invalidSourceRecord;
  const rows = features(JSON.parse(await readCapture('permit')));
  if (rows.length !== 1) throw invalidSourceRecord;
  const [r] = rows;
  const item = listed(r);
  if (
    item.request_identifier !== input.captures.request_identifier ||
    req.multiValueQueryString.where?.join() !== clause(item)
  )
    throw invalidSourceRecord;
  const site = siteOf(r);
  const value = improvement(r);
  const key = 'property_improvement';
  await writeJson('source_http_request_permit', req);
  await entity(key, value, 'permit');
  await entity('normalized_address', site, 'permit');
  await link('property_improvement_has_address', key, 'normalized_address');
  await entity(
    'file',
    {
      name: 'City of Boulder permit ' + r.PermitNum,
      document_type: 'BuildingPermit',
      original_url:
        url +
        '?where=' +
        encodeURIComponent(clause(item)).replace(/'/g, '%27') +
        '&outFields=%2A&returnGeometry=false&f=json',
    },
    'permit',
  );
  await link('property_improvement_has_file', key, 'file');
  if (clean(r.BOCOPIN)) {
    if (typeof r.BOCOPIN !== 'string' || !/^(?!0{12})\d{12}$/.test(r.BOCOPIN))
      throw Error('Invalid county parcel identifier');
    const parcel = { parcel_identifier: r.BOCOPIN };
    await entity('parcel', parcel, 'permit');
    await link('parcel_has_property_improvement', 'parcel', key);
    const property = {
      ...parcel,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    };
    if (/Single Family/.test(r.PermitType) || /\bSFD\b/.test(upper(r.Description)))
      Object.assign(property, {
        property_type: 'SingleFamily',
        property_usage_type: 'Residential',
      });
    if (
      /Single Family Detached Dwelling/.test(r.PermitType) ||
      /\bSFD\b/.test(upper(r.Description))
    )
      property.structure_form = 'SingleFamilyDetached';
    if (/Multifamily/.test(r.PermitType))
      Object.assign(property, {
        property_type: 'MultipleFamily',
        property_usage_type: 'Residential',
      });
    if (/Townhome/.test(r.PermitType))
      Object.assign(property, { property_type: 'Townhouse', property_usage_type: 'Residential' });
    if (/^[1-9]\d*$/.test(r.ExistingHousingUnits) && !r.NewHousingUnits && !r.RemovedHousingUnits)
      property.number_of_units = Number(r.ExistingHousingUnits);
    await entity('property', property, 'permit');
    await link('property_has_property_improvement', 'property', key);
  }
  const company = clean(r.ContractorCompanyName);
  if (
    company &&
    !/^(?:CONTRACTOR OF RECORD NOT DESIGNATED|N\/?A|NONE|UNKNOWN|OWNER|HOMEOWNER|TBD|NOT APPLICABLE)$/i.test(
      company,
    )
  ) {
    await entity('company', { name: company, sunbiz_document_number: null }, 'permit');
    await link('property_improvement_has_contractor', key, 'company');
  }
  if (value.improvement_status !== 'Completed') return;
  const desc = upper(r.Description);
  if (value.improvement_type === 'MechanicalHVAC') {
    const utility = {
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
    };
    const tons = desc.match(/\b(\d+(?:\.\d+)?)\s*TONS?\b/g) || [];
    const seer = desc.match(/\b(\d+(?:\.\d+)?)\s*SEER\b/g) || [];
    if (tons.length === 1 && !/\d\s+\d+\/\d+\s*TON|\d[\/-]\d+\s*TON/.test(desc))
      utility.hvac_capacity_tons = parseFloat(tons[0]);
    if (seer.length === 1) utility.hvac_seer_rating = parseFloat(seer[0]);
    if (utility.hvac_capacity_tons || utility.hvac_seer_rating) {
      await entity('utility', utility, 'permit');
      await link('property_improvement_has_utility', key, 'utility');
    }
  }
  if (
    value.improvement_type === 'Roofing' &&
    /\b(?:DIMENSIONAL|ASPHALT|ARCHITECTURAL) SHINGLES?\b/.test(desc)
  ) {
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
    structure.roof_material_type = 'Shingle';
    await entity('structure', structure, 'permit');
    await link('property_improvement_has_structure', key, 'structure');
  }
  if (
    value.improvement_type === 'Solar' &&
    /ROOF MOUNTED SOLAR INSTALLATION/.test(desc) &&
    /SOLAR MODULES|SOLAR PANELS/.test(desc)
  ) {
    const utility = {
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
    };
    utility.solar_panel_present = true;
    const inv = desc.match(/\b(IQ[\w-]+) ENPHASE MICROINVERTERS?\b/);
    if (inv) {
      utility.solar_inverter_manufacturer = 'Enphase';
      utility.solar_inverter_model = inv[1];
    }
    await entity('utility', utility, 'permit');
    await link('property_improvement_has_utility', key, 'utility');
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
