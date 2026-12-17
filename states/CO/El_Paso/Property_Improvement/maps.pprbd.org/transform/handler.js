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

function situs(card) {
  // The assessor's "adr" field can be a mailing address. Use the situs header only.
  const header = card.parcel.header.header_address;
  const addresses = Array.isArray(header)
    ? header
    : header?.trim().startsWith('[')
      ? JSON.parse(header)
      : [header || ''];
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'El Paso',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  if (addresses.length !== 1) return address;
  const parts = addresses[0].trim().toUpperCase().split(/\s+/);
  if (!/^\d+[A-Z]?$/.test(parts[0])) return address;
  address.street_number = parts.shift();
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/;
  if (direction.test(parts[0])) address.street_pre_directional_text = parts.shift();
  if (direction.test(parts[parts.length - 1])) address.street_post_directional_text = parts.pop();
  const suffix =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix && parts.length > 1) {
    address.street_suffix_type = suffix;
    parts.pop();
  }
  if (parts.length && !parts.some((s) => direction.test(s))) address.street_name = parts.join(' ');
  return address;
}

function parcelProperty(card) {
  const {
    id,
    parcel: { sections },
  } = card;
  const details = sections[0][0][0];
  if (details.id !== id) throw Error('Assessor section mismatch');
  const legal = details.legalText?.trim() || null;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  // Only parse a platted description with an explicit subdivision or filing marker.
  const plat = legal
    ?.replace(/\s+/g, ' ')
    .match(
      /^(?:LOT|TRACT) [\w-]+ (?:BL(?:OC)?K [\w-]+ )?(.+?) (?:SUB(?:DIVISION)?|FIL(?:ING)?)\b/i,
    );
  if (plat) property.subdivision = plat[1];
  if (details.zone?.trim()) property.zoning = details.zone.trim();
  const buildings = sections[2]?.[0] ?? [];
  if (buildings.length === 1) {
    const { YearBlt, UnitCount, ResStyle } = buildings[0];
    if (Number.isInteger(YearBlt) && YearBlt >= 1000) {
      property.property_structure_built_year = YearBlt;
      property.build_status = 'Improved';
    }
    if (Number.isInteger(UnitCount) && UnitCount > 0) property.number_of_units = UnitCount;
    if (ResStyle === 'MODULAR') property.structure_form = 'Modular';
  }
  const uses = sections[1]?.[0] ?? [];
  if (uses.some((u) => u.id != null && u.id !== id)) throw Error('Land schedule mismatch');
  if (
    uses.length &&
    uses.every((u) =>
      /^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(u.CountyUseDescription),
    )
  )
    property.property_usage_type = 'Residential';
  return property;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures.filter((c) => c.name.startsWith('permit-'));
  if (captures.length !== 1) throw Error('Expected one permit selection');
  const [capture] = captures;
  const data = JSON.parse(await readCapture(capture.name));
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permits response');
  const rows = data.features.map((f) => f.attributes);
  const matches = rows.filter((p) => 'permit-' + p.PermitNum.toLowerCase() === capture.name);
  if (matches.length !== 1) throw Error('Permit number mismatch');
  const selected = matches[0];
  if (input.permit_number != null && input.permit_number !== selected.PermitNum)
    throw Error('Permit selection mismatch');
  const id = selected.parcel;
  if (
    !/^\d{10}$/.test(id) ||
    capture.request.multiValueQueryString.where[0] !== "parcel='" + id + "'" ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Permit parcel mismatch');
  // Keep the permit as issued in the capture. Link the assessor's current
  // parcel address, even when a historical permit used a different ZIP.
  const card = JSON.parse(await readCapture('card'));
  const request = input.captures.captures.find((c) => c.name === 'card')?.request;
  if (
    !card.active ||
    card.id !== id ||
    card.parcel?.header?.par !== id ||
    request?.url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + id
  )
    throw Error('Permit and assessor parcels disagree');
  const site = situs(card);
  if (!site.street_number || !site.street_name) throw Error('Ambiguous assessor address');
  const field = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase();
  function sameStreet(p) {
    return (
      p.AddressLow === p.AddressHigh &&
      field(p.AddressLow) === site.street_number &&
      field(p.StreetName) === site.street_name &&
      field(p.StreetType) === field(site.street_suffix_type) &&
      field(p.StreetDir) === field(site.street_pre_directional_text) &&
      !site.street_post_directional_text &&
      field(p.AddressSuite) === field(site.unit_identifier)
    );
  }
  await writeJson('source_http_request', capture.request);
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('source_http_request_card', request);
  await writeJson('property', parcelProperty(card));
  await writeRelationship({
    type: 'property_has_source_http_request',
    name: 'rel_property_source',
    from: 'property',
    to: 'source_http_request_card',
  });
  const seen = new Set();
  let index = 0;
  for (const p of rows) {
    // Some older rows omit the state. A secondary permit still needs a
    // matching county district, parcel and complete street with no contradictions.
    if (
      p.parcel !== id ||
      p.PermitDept !== 'B' ||
      !(p.EPC_BOCC_DistrictNum > 0) ||
      ((p === selected || field(p.StreetState)) && p.StreetState !== 'CO')
    )
      throw Error('Permit parcel mismatch');
    if (!/^[A-Z0-9]+$/.test(p.PermitNum) || seen.has(p.PermitNum))
      throw Error('Missing or ambiguous building permit');
    seen.add(p.PermitNum);
    // A schedule can include old permits explicitly addressed to another street.
    // Reject that selection, but do not discard other independently matched work.
    if (!sameStreet(p)) {
      if (p === selected) throw Error('Permit street and assessor situs disagree');
      continue;
    }
    const description = p.ProjectDesc?.toUpperCase() || '';
    const roof = /\bRE[ -]?ROOF\b/.test(description);
    const residential = /^(RESIDENCE|RES-MODULAR)$/.test(description);
    const type = roof
      ? 'Roofing'
      : /\bSOLAR\b/.test(description)
        ? 'Solar'
        : residential
          ? 'ResidentialConstruction'
          : 'GeneralBuilding';
    const status = { F: 'Completed', O: 'Permitted', L: 'OnHold', P: 'Planned' };
    const name = p === selected ? 'property_improvement' : 'property_improvement_' + ++index;
    await writeJson(name, {
      permit_number: p.PermitNum,
      permit_issue_date: issueDate(p.PermitDate),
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
    await writeRelationship({
      type: 'property_has_property_improvement',
      name: 'rel_property_' + name,
      from: 'property',
      to: name,
    });
    await writeRelationship({
      type: 'property_improvement_has_source_http_request',
      name: 'rel_source_' + name,
      from: name,
      to: 'source_http_request',
    });
  }
  await writeJson('normalized_address', site);
  await writeRelationship({
    type: 'normalized_address_has_source_http_request',
    name: 'rel_address_source',
    from: 'normalized_address',
    to: 'source_http_request_card',
  });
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
  await writeRelationship({
    type: 'parcel_has_source_http_request',
    name: 'rel_source_parcel',
    from: 'parcel',
    to: 'source_http_request',
  });
}
