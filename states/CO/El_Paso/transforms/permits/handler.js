// ArcGIS returns epoch milliseconds. Use Denver's local calendar date at issuance.
function issueDate(ms) {
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime()))
    return null;
  const year = new Date(ms).getUTCFullYear();
  const sunday = (month, day, hour) => {
    const start = Date.UTC(year, month, day, hour);
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000;
  };
  const start = year >= 2007 ? sunday(2, 8, 9) : sunday(3, year >= 1987 ? 1 : 24, 9);
  const end = year >= 2007 ? sunday(10, 1, 8) : sunday(9, 25, 8);
  const offset = ms >= start && ms < end ? 6 : 7;
  return new Date(ms - offset * 3600000).toISOString().slice(0, 10);
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const { captures, request_identifier: number } = input.captures;
  const capture = captures[0];
  const request = capture?.request;
  const query = request?.multiValueQueryString?.where;
  if (captures.length !== 1 || capture.name !== 'permit' || request?.method !== 'GET' ||
      request.url !== 'https://maps.pprbd.org/server/rest/services/Permits_Full_B_WM/MapServer/0/query' ||
      typeof number !== 'string' || !/^[A-Z0-9]+$/.test(number) || query?.length !== 1 ||
      query[0] !== "PermitNum='" + number + "'") throw Error('Expected one PPRBD permit request');
  const data = JSON.parse(await readCapture('permit'));
  const p = data.features?.[0]?.attributes;
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      !Number.isInteger(p?.OBJECTID) || p.PermitNum !== number || p.PermitDept !== 'B' ||
      !(p.EPC_BOCC_DistrictNum > 0) || p.StreetState !== 'CO')
    return reject('INVALID_PERMIT_RECORD');

  const field = value => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  const street = field(p.StreetName);
  const direction = field(p.StreetDir);
  const unit = field(p.AddressSuite).replace(/^(?:#|UNIT |APT |STE |SUITE )\s*/, '');
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(field(p.StreetZip));
  const suffix = 'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
    .split(' ').find(s => s.toUpperCase() === field(p.StreetType));
  if (!Number.isInteger(p.AddressLow) || p.AddressLow < 1 || p.AddressLow !== p.AddressHigh ||
      !/^[A-Z0-9 .'-]+$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:N|S|E|W|NE|NW|SE|SW|UNIT|APT|STE|SUITE|BLDG|UNKNOWN|NULL|UNASSIGNED|NONE|TBD|NO ADDRESS)\b/.test(street) ||
      (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
      (field(p.StreetType) && !suffix) ||
      (field(p.AddressSuite) && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(UNKNOWN|TBD|NONE)$/.test(unit))))
    return reject('INVALID_PERMIT_SITUS');
  const normalized = {
    country_code: 'US', state_code: p.StreetState, county_name: 'El Paso',
    city_name: field(p.StreetCity) || null, postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null, street_number: String(p.AddressLow),
    street_name: street, street_pre_directional_text: direction || null,
    street_post_directional_text: null, street_suffix_type: suffix || null,
    unit_identifier: unit || null, route_number: null,
  };
  const issued = issueDate(p.PermitDate);
  if (!issued) return reject('INVALID_PERMIT_DATE');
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
  const description = p.ProjectDesc?.toUpperCase() || '';
  const roof = /\bRE[ -]?ROOF\b/.test(description);
  const residential = /^(RESIDENCE|RES-MODULAR)$/.test(description);
  const type = roof
    ? 'Roofing'
    : /\bSOLAR\b/.test(description)
      ? 'Solar'
      : residential
        ? 'ResidentialConstruction'
        : null;
  // F is Finaled. Locked and Pending do not establish a project phase.
  const status = { F: 'Completed', O: 'Permitted' };
  await writeJson(name, {
    permit_number: p.PermitNum,
    permit_issue_date: issued,
    improvement_type: type,
    improvement_action:
      roof && /REPLACE|TEAR OFF/.test(description)
        ? 'Replacement'
        : residential && p.ProjectCode === '101'
          ? 'New'
          : null,
    improvement_status: status[p.PermitStatus] ?? null,
    completion_date: null,
    contractor_type: null,
  });
  const parcel = p.parcel;
  await link('property_improvement_has_source_http_request', name, source);
  await link('property_improvement_has_address', name, 'normalized_address');
  if (typeof parcel === 'string' && /^\d{10}$/.test(parcel)) {
    await writeJson('parcel', { parcel_identifier: parcel });
    await link('parcel_has_property_improvement', 'parcel', name);
    await link('parcel_has_source_http_request', 'parcel', source);
  }
}
