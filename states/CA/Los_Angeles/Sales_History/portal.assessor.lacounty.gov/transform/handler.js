function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/\./g, '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APT|STE|#)\s*/, '') : null;
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function positiveInteger(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  const ain = parcel.AIN;
  const request = name => input.captures.captures.find(c => c.name === name).request;
  if (!/^\d{10}$/.test(ain) || request('detail').multiValueQueryString.ain[0] !== ain ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Parcel identity mismatch');

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request(name));
    if (input.capture_documents?.[name])
      await link('source_http_request_has_source_document', stem, input.capture_documents[name]);
    return stem;
  }

  const detail = await source('detail');
  const property = {
    parcel_identifier: ain,
    property_legal_description_text: parcel.LegalDescription?.trim() || null,
    property_type: positiveInteger(parcel.SqftMain) ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (/family residence|apartment|residential/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', detail);

  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  await writeJson('normalized_address', situs);
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', detail);

  const location = {
    latitude: parcel.Latitude, longitude: parcel.Longitude,
    township: null, range: null, section: null, block: null,
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
  };
  await writeJson('location', location);
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', detail);

  const data = JSON.parse(await readCapture('history'));
  if (data.AIN !== ain || request('history').multiValueQueryString.ain[0] !== ain)
    throw Error('Assessor history belongs to a different parcel');
  const history = await source('history');
  const url = request('history').url + '?ain=' + ain;
  await writeJson('file', { name: url.split('/').pop().split('?')[0] + '.json', original_url: url });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', history);

  // The standalone group admits one sale. Keep the latest full-DTT transfer
  // and preserve the complete history, including corrections, in the capture.
  const sales = [];
  for (const row of data.Parcel_OwnershipHistory) {
    if (!/^Sale for Consideration - Full DTT\s*$/i.test(row.DocumentTypeDesc)) continue;
    const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row.RecordingDate);
    if (!date) throw Error('Sale missing recording date');
    const sale = { ownership_transfer_date: date[3] + '-' + date[1] + '-' + date[2] };
    // This is an indicated price derived by the assessor from transfer tax.
    // A multi-parcel transaction price cannot be assigned to this parcel.
    if (row.NumberOfParcels === '1' && positiveInteger(row.DTTSalePrice))
      sale.purchase_price_amount = Number(row.DTTSalePrice);
    sales.push(sale);
  }
  if (!sales.length) throw Error('No full-DTT sales in assessor history');
  sales.sort((a, b) => b.ownership_transfer_date.localeCompare(a.ownership_transfer_date));
  await writeJson('sales_history', sales[0]);
  await link('property_has_sales_history', 'property', 'sales_history');
  await link('sales_history_has_source_http_request', 'sales_history', history);
  await link('sales_history_has_file', 'sales_history', 'file');
}
