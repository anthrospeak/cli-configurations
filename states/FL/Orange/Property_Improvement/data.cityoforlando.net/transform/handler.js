import { load } from 'cheerio';
function propertyCard($) {
  const heading = $('h1');
  const parts = heading
    .text()
    .trim()
    .match(
      /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (heading.length !== 1 || !parts) throw Error('Missing unique OCPA property heading');
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  const physical = $('fieldset')
    .filter((_, el) => $(el).children('legend').text().trim() === 'Physical Address')
    .clone();
  if (physical.length !== 1) throw Error('Missing unique physical address');
  physical.find('legend').remove();
  physical.find('br').replaceWith('\n');
  const lines = physical
    .text()
    .split(/\n/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (lines.length !== 2 || !city || city[2] === '00000')
    throw Error('Incomplete OCPA physical address');
  const situs = address(lines[0], city[1], city[2], city[3]);
  if (
    /\b(?:condo|condominium)\b/i.test($('#PropertyUse').text()) &&
    !situs.unit_identifier &&
    /\bUNIT\s+[A-Z0-9]/i.test($('#PropertyDescription').text())
  )
    throw Error('Missing condominium unit');
  return { id, situs, street: lines[0].toUpperCase() };
}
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
    !city ||
    !/[A-Z]/.test(parts.join(' ')) ||
    /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
    (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || ''))
  )
    throw Error('Incomplete street or unit');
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

function issuedPermit(rows, id) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id) ||
    rows[0].permit_number !== id ||
    typeof rows[0].parcel_number !== 'string' ||
    !/^\d{6}[A-Z0-9]{9}$/.test(rows[0].parcel_number)
  )
    throw Error('No unique single-parcel permit');
  const row = rows[0];
  const date = row.issue_permit_date;
  if (
    !/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?$/.test(date) ||
    !Number.isFinite(Date.parse(date + 'Z')) ||
    new Date(date + 'Z').toISOString().slice(0, 10) !== date.slice(0, 10) ||
    !row.permit_address
  )
    throw Error('Missing or invalid issued permit evidence');
  return row;
}
function confirm(row, $) {
  const { id, street, situs } = propertyCard($);
  const line = row.permit_address.trim().replace(/\s+/g, ' ').toUpperCase();
  if (row.parcel_number !== id || line !== street)
    throw Error('Permit and property card disagree on parcel or street/unit');
  return situs;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const source = captures.find((c) => c.name === 'permit')?.request;
  const card = captures.find((c) => c.name === 'property-card')?.request;
  const id = source?.multiValueQueryString?.permit_number;
  if (
    captures.length !== 2 ||
    source?.url !== 'https://data.cityoforlando.net/resource/ryhf-m453.json' ||
    !Array.isArray(id) ||
    id.length !== 1 ||
    id[0] !== input.captures.request_identifier
  )
    throw Error('Wrong permit query');
  const row = issuedPermit(JSON.parse(await readCapture('permit')), id[0]);
  if (
    card?.url !==
    'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + row.parcel_number
  )
    throw Error('Wrong permit card');
  const situs = confirm(row, load(await readCapture('property-card')));
  for (const [key, request, name] of [
    ['permit', source, 'source_http_request'],
    ['property-card', card, 'source_http_request_card'],
  ]) {
    const doc = input.capture_documents?.[key];
    if (!doc || request.method !== 'GET') throw Error('Need embedded permit and card');
    await writeJson(name, request);
    await writeRelationship({
      type: 'source_http_request_has_source_document',
      name: 'source_http_request_has_source_document_' + name,
      from: name,
      to: doc,
    });
  }
  const type = {
    'Building Permit': 'GeneralBuilding',
    'Demolition Permit': 'Demolition',
    'Mechanical Permit': 'MechanicalHVAC',
    'Fire Permit': 'FireProtectionSystem',
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    GAS: 'GasInstallation',
  }[row.application_type];
  if (typeof type !== 'string') throw Error('Expected an issued permit');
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
  await writeJson('normalized_address', situs);
  await writeJson('property_improvement', permit);
  for (const from of ['parcel', 'normalized_address']) {
    const type = from + '_has_source_http_request';
    await writeRelationship({ type, name: type, from, to: 'source_http_request_card' });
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
