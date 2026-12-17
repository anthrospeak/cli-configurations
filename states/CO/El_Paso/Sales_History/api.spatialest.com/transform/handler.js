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

function sales(table, id) {
  const columns = ['Sale Date', 'Sale Price', 'Sale Type', 'Reception'].map((k) =>
    table.headers.indexOf(k),
  );
  if (columns.some((i) => i < 0)) throw Error('Unexpected sales columns');
  return table.body
    .map((item) => {
      if (item.subdata.find((c) => c.title === 'Schedule No')?.value !== id)
        throw Error('Sale parcel mismatch');
      const [date, amount, type, reception] = columns.map((i) => item.row[i]);
      const parts = date?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
      if (!parts) throw Error('Missing sale date');
      const key = /^\d+$/.test(String(reception))
        ? String(reception)
        : 'date-' + parts[3] + parts[1] + parts[2];
      return { date: parts[3] + '-' + parts[1] + '-' + parts[2], amount, type, key };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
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
  const capture = input.captures.captures.find((c) => /^sales-(?:date-)?\d+$/.test(c.name));
  if (capture?.request.url !== 'https://api.spatialest.com/v1/co/elpaso/sales-history/' + id)
    throw Error('Sales request mismatch');
  const table = JSON.parse(await readCapture(capture.name)).payload.table;
  const matches = sales(table, id).filter((row) => 'sales-' + row.key === capture.name);
  if (matches.length !== 1) throw Error('Sale reception mismatch');
  const sale = matches[0];
  const entity = { ownership_transfer_date: sale.date };
  const price = String(sale.amount).replace(/[$,]/g, '');
  // Do not allocate a multi-parcel transaction's full consideration to this parcel.
  if (/^\d+(\.\d+)?$/.test(price) && sale.type !== 'Multiple Properties')
    entity.purchase_price_amount = Number(price);
  if (sale.type === 'Arms-Length Sale') entity.sale_type = 'TypicallyMotivated';
  await writeJson('property', property);
  await writeJson('sales_history', entity);
  await writeJson('source_http_request_sales', capture.request);
  await writeJson('file', {
    name: 'El Paso County sale ' + sale.key,
    original_url: capture.request.url,
  });
  await writeRelationship({
    type: 'property_has_sales_history',
    name: 'rel_sale',
    from: 'property',
    to: 'sales_history',
  });
  await writeRelationship({
    type: 'property_has_source_http_request',
    name: 'rel_property_source',
    from: 'property',
    to: 'source_http_request',
  });
  for (const from of ['sales_history', 'property']) {
    await writeRelationship({ type: from + '_has_file', name: 'rel_file_' + from, from, to: 'file' });
  }
  for (const from of ['file', 'sales_history']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request_sales',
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
