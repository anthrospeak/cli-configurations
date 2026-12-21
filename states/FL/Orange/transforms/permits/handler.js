function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$|SUITE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE|SUITE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix =
    parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (
    !num ||
    !/^[1-9]/.test(num) ||
    !parts.length ||
    !/[A-Z]/.test(parts.join(' ')) ||
    /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
    (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || ''))
  )
    return { reason: 'INVALID_STREET_OR_UNIT' };
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city?.toUpperCase() ?? null,
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}

function issuedPermit(rows, id) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id) ||
    rows[0]?.permit_number !== id ||
    typeof rows[0].parcel_number !== 'string' ||
    !/^\d{6}[A-Z0-9]{9}$/.test(rows[0].parcel_number)
  )
    return { reason: 'NO_UNIQUE_PARCEL_PERMIT' };
  const row = rows[0];
  const date = row.issue_permit_date;
  if (
    typeof date !== 'string' ||
    typeof row.application_type !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?$/.test(date) ||
    !Number.isFinite(Date.parse(date + 'Z')) ||
    new Date(date + 'Z').toISOString().slice(0, 10) !== date.slice(0, 10) ||
    typeof row.permit_address !== 'string' ||
    !row.permit_address
  )
    return { reason: 'INVALID_PERMIT_EVIDENCE' };
  return { row };
}
export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures;
  const source = captures.find((c) => c.name === 'permit')?.request;
  const id = source?.multiValueQueryString?.permit_number;
  if (
    captures.length !== 1 ||
    source?.method !== 'GET' ||
    source?.url !== 'https://data.cityoforlando.net/resource/ryhf-m453.json' ||
    !Array.isArray(id) ||
    id.length !== 1 ||
    typeof id[0] !== 'string' ||
    id[0] !== input.captures.request_identifier
  )
    return reject('WRONG_PERMIT_QUERY');
  const doc = input.capture_documents?.permit;
  if (!doc) throw Error('Need embedded permit');
  const raw = await readCapture('permit');
  let rows;
  try {
    rows = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return reject('INVALID_PERMIT_JSON');
    throw error;
  }
  const { row, reason } = issuedPermit(rows, id[0]);
  if (reason) return reject(reason);
  const situs = address(row.permit_address);
  if (situs.reason) return reject(situs.reason);
  const type = {
    'Building Permit': 'GeneralBuilding',
    'Demolition Permit': 'Demolition',
    'Mechanical Permit': 'MechanicalHVAC',
    'Fire Permit': 'FireProtectionSystem',
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    GAS: 'GasInstallation',
  }[row.application_type];
  if (typeof type !== 'string') return reject('INVALID_PERMIT_TYPE');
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
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document_source_http_request',
    from: 'source_http_request',
    to: doc,
  });
  await writeJson('parcel', { parcel_identifier: row.parcel_number });
  await writeJson('normalized_address', situs);
  await writeJson('property_improvement', permit);
  for (const from of ['parcel', 'normalized_address']) {
    const type = from + '_has_source_http_request';
    await writeRelationship({ type, name: type, from, to: 'source_http_request' });
  }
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
