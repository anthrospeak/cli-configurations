function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix = parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (!parts.length || !city) throw Error('Incomplete situs address');
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city.toUpperCase(),
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const document = input.capture_documents?.['permit'];
  const source = input.captures.captures.find((c) => c.name === 'permit')?.request;
  if (!document || !source) throw Error('Use --embed-captures with an original prepare response');
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const [row] = JSON.parse(await readCapture('permit'));
  const query = source.multiValueQueryString;
  if (
    query?.parcel_number?.[0] !== row?.parcel_number ||
    (query?.permit_number && query.permit_number[0] !== row?.permit_number)
  )
    throw Error('Permit capture does not match the parcel or permit requested');
  if (
    !row?.permit_number ||
    !/^\d{6}[A-Z0-9]{9}$/.test(row.parcel_number) ||
    (input.parcel && input.parcel.parcel_identifier !== row.parcel_number)
  )
    throw Error('Invalid permit or parcel mismatch');
  const type = {
    'Building Permit': 'GeneralBuilding',
    'Demolition Permit': 'Demolition',
    'Mechanical Permit': 'MechanicalHVAC',
    'Fire Permit': 'FireProtectionSystem',
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    GAS: 'GasInstallation',
  }[row.application_type];
  if (!type || !/^\d{4}-\d\d-\d\dT/.test(row.issue_permit_date))
    throw Error('Expected an issued permit');
  const building = {
    Roof: 'Roofing',
    Fence: 'Fencing',
    SFR: 'ResidentialConstruction',
    Pool: 'PoolSpaInstallation',
    Addition: 'BuildingAddition',
  };
  const action = {
    New: 'New',
    Alt: 'Alteration',
    Alteration: 'Alteration',
    Repair: 'Repair',
    Addition: 'Addition',
    Replacement: 'Replacement',
  };
  const status = {
    Finaled: 'Completed',
    Open: 'Permitted',
    Hold: 'OnHold',
    Cancelled: 'Cancelled',
    Canceled: 'Cancelled',
  };
  const permit = {
    permit_number: row.permit_number,
    permit_issue_date: row.issue_permit_date.slice(0, 10),
    improvement_type: type === 'GeneralBuilding' ? building[row.worktype] || type : type,
    improvement_action: action[row.worktype] || null,
    improvement_status: status[row.application_status] || null,
    completion_date: null,
    contractor_type: null,
  };
  await writeJson('parcel', { parcel_identifier: row.parcel_number });
  await writeJson('normalized_address', address(row.permit_address, 'Orlando'));
  await writeJson('property_improvement', permit);
  await writeRelationship({
    type: 'property_improvement_has_source_http_request',
    name: 'property_improvement_has_source_http_request',
    from: 'property_improvement',
    to: 'source_http_request',
  });
  await writeRelationship({
    type: 'parcel_has_property_improvement',
    name: 'parcel_has_property_improvement',
    from: 'parcel',
    to: 'property_improvement',
  });
  await writeRelationship({
    type: 'property_improvement_has_address',
    name: 'property_improvement_has_address',
    from: 'property_improvement',
    to: 'normalized_address',
  });
}
