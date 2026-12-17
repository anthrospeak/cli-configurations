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
  const values = sections[0][1][0];
  const levies = sections[4]?.[0];
  const first = levies?.[0];
  if (
    values.id !== id ||
    !Number.isInteger(first?.entityyear) ||
    !levies.every(
      (l) => l.par === id && l.entityyear === first.entityyear && l.parcellevy === first.parcellevy,
    )
  ) {
    throw Error('Missing or inconsistent levy data');
  }
  function amount(value) {
    const text = String(value).replace(/[$,]/g, '').trim();
    if (!/^\d+(?:\.\d+)?$/.test(text)) throw Error('Unexpected assessor number');
    return Number(text);
  }
  // School and other jurisdictions use different assessment bases. No bill is inferred.
  const tax = {
    tax_year: first.entityyear,
    millage_rate: amount(first.parcellevy),
    property_market_value_amount: amount(values.TotMkt),
    property_land_amount: amount(values.landmarket),
    property_building_amount: amount(values.impmarket),
    property_assessed_value_amount: amount(values.TotAssd_NonSchool),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (details.TaxStatus === 'Taxable') {
    tax.school_taxable_value_amount = amount(values.TotAssd_School);
    tax.county_taxable_value_amount = amount(values.TotAssd_NonSchool);
  }
  await writeJson('property', property);
  await writeJson('tax', tax);
  await writeRelationship({ type: 'property_has_tax', name: 'rel_tax', from: 'property', to: 'tax' });
  for (const from of ['tax', 'property']) {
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
  await writeJson('file', { name: 'El Paso County assessor record', original_url: request.url });
  await writeRelationship({
    type: 'file_has_source_http_request',
    name: 'rel_file_source',
    from: 'file',
    to: 'source_http_request',
  });
  await writeRelationship({
    type: 'property_has_file',
    name: 'rel_property_file',
    from: 'property',
    to: 'file',
  });
  await writeRelationship({ type: 'tax_has_file', name: 'rel_tax_file', from: 'tax', to: 'file' });
}
