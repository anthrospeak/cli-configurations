// ArcGIS returns epoch milliseconds. Use Denver's local calendar date at issuance.
function issueDate(ms) {
  if (!Number.isFinite(ms)) throw Error('Missing permit date');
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

function address(p) {
  const suffixes =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv';
  const suffix = suffixes.split(' ').find((s) => s.toUpperCase() === p.StreetType?.trim().toUpperCase());
  const street = p.StreetName?.trim().toUpperCase();
  const zip = p.StreetZip?.trim().match(/^(\d{5})(?:-?(\d{4}))?$/);
  const direction = p.StreetDir?.trim().toUpperCase();
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'El Paso',
    city_name: p.StreetCity?.trim().toUpperCase() || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
    street_number: p.AddressLow && p.AddressLow === p.AddressHigh ? String(p.AddressLow) : null,
    street_name: street && !/\b(N|S|E|W|NW|NE|SW|SE)\b/.test(street) ? street : null,
    street_pre_directional_text: /^(N|S|E|W|NW|NE|SW|SE)$/.test(direction) ? direction : null,
    street_post_directional_text: null,
    street_suffix_type: suffix || null,
    unit_identifier: p.AddressSuite?.trim() || null,
    route_number: null,
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find((c) => c.name.startsWith('permit-'));
  const data = JSON.parse(await readCapture(capture.name));
  const matches = data.features.filter(
    (f) => 'permit-' + f.attributes.PermitNum.toLowerCase() === capture.name,
  );
  if (matches.length !== 1) throw Error('Permit number mismatch');
  const p = matches[0].attributes;
  const id = p.parcel;
  if (
    !/^\d{10}$/.test(id) ||
    p.PermitDept !== 'B' ||
    !(p.EPC_BOCC_DistrictNum > 0) ||
    p.StreetState !== 'CO' ||
    capture.request.multiValueQueryString.where[0] !== "parcel='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Permit parcel mismatch');
  const description = p.ProjectDesc?.toUpperCase() || '';
  const roof = /\bRE[ -]?ROOF\b/.test(description);
  const type = roof ? 'Roofing' : /\bSOLAR\b/.test(description) ? 'Solar' : 'GeneralBuilding';
  const status = { F: 'Completed', O: 'Permitted', L: 'OnHold', P: 'Planned' };
  await writeJson('property_improvement', {
    permit_number: p.PermitNum,
    permit_issue_date: issueDate(p.PermitDate),
    improvement_type: type,
    improvement_action: roof && /REPLACE|TEAR OFF/.test(description) ? 'Replacement' : null,
    improvement_status: status[p.PermitStatus] ?? null,
    completion_date: null,
    contractor_type: null,
  });
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('source_http_request', capture.request);
  await writeJson('normalized_address', address(p));
  await writeRelationship({
    type: 'parcel_has_property_improvement',
    name: 'rel_permit',
    from: 'parcel',
    to: 'property_improvement',
  });
  await writeRelationship({
    type: 'property_improvement_has_address',
    name: 'rel_address',
    from: 'property_improvement',
    to: 'normalized_address',
  });
  for (const from of ['property_improvement', 'normalized_address', 'parcel']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request',
    });
  }
}
