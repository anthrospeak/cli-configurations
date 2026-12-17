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

function location(card, legal) {
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)\b/i)?.[1] ?? null,
    block: legal?.match(/\bBL(?:OC)?K\s+([\w-]+)\b/i)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
  };
  // Approximate the location by the center of the assessor's parcel extent.
  const points = Array.from((card.parcel.bounds || '').matchAll(/(-\d+\.\d+)\s+(\d+\.\d+)/g));
  if (points.length) {
    const midpoint = (i) => {
      const values = points.map((p) => Number(p[i]));
      return (Math.min(...values) + Math.max(...values)) / 2;
    };
    location.longitude = midpoint(1);
    location.latitude = midpoint(2);
  }
  return location;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const card = JSON.parse(await readCapture('card'));
  const request = input.captures.captures.find((c) => c.name === 'card').request;
  const id = card.id;
  if (
    !/^\d{10}$/.test(id) ||
    card.parcel.header.par !== id ||
    request.url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + id ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Parcel mismatch');
  const sections = card.parcel.sections;
  const details = sections[0][0][0];
  if (details.id !== id) throw Error('Assessor section mismatch');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: details.legalText?.trim() || null,
  };
  await writeJson('source_http_request', request);
  if (details.zone?.trim()) property.zoning = details.zone.trim();
  const buildings = sections[2]?.[0] ?? [];
  if (buildings.length === 1) {
    const { YearBlt, UnitCount } = buildings[0];
    if (Number.isInteger(YearBlt) && YearBlt >= 1000) property.property_structure_built_year = YearBlt;
    if (Number.isInteger(UnitCount) && UnitCount > 0) property.number_of_units = UnitCount;
  }
  const uses = sections[1]?.[0] ?? [];
  if (
    uses.length &&
    uses.every((u) =>
      /^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(u.CountyUseDescription),
    )
  ) {
    property.property_usage_type = 'Residential';
  }
  await writeJson('property', property);
  await writeJson('parcel', { parcel_identifier: id });
  await writeRelationship({
    type: 'property_has_parcel',
    name: 'rel_parcel',
    from: 'property',
    to: 'parcel',
  });
  for (const from of ['parcel', 'property']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request',
    });
  }
  await writeJson('normalized_address', situs(card));
  await writeJson('location', location(card, property.property_legal_description_text));
  for (const [key, to] of [
    ['address', 'normalized_address'],
    ['location', 'location'],
  ]) {
    await writeRelationship({ type: 'property_has_' + key, name: 'rel_' + key, from: 'property', to });
    await writeRelationship({
      type: to + '_has_source_http_request',
      name: 'rel_source_' + key,
      from: to,
      to: 'source_http_request',
    });
  }
}
