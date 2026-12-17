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

function assessorProperty(parcel) {
  const legal = parcel.LegalDescription?.trim() || null;
  const property = {
    parcel_identifier: parcel.AIN,
    property_legal_description_text: legal,
    property_type: positiveInteger(parcel.SqftMain) ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (/family residence|apartment|residential/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && property.property_type === 'Building')
    property.build_status = 'Improved';
  if (parcel.ParcelType === 'Regular Fee Parcel') property.ownership_estate_type = 'FeeSimple';
  if (parcel.UseCode2ndDigit === 'Double, Duplex, or Two Units') property.structure_form = 'Duplex';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  return property;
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
  const property = assessorProperty(parcel);
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', detail);

  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  await writeJson('normalized_address', situs);
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', detail);

  const location = {
    latitude: parcel.Latitude, longitude: parcel.Longitude,
    township: null, range: null, section: null,
    block: /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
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

  // Keep the latest full-DTT sale as the single primary relationship.
  // Other documented transfers may establish a date without a purchase price.
  const sales = [];
  const seen = new Set();
  for (const row of data.Parcel_OwnershipHistory) {
    const type = row.DocumentTypeDesc?.trim() || '';
    const reason = row.DocumentReasonCodeDesc?.trim() || '';
    const full = /^Sale for Consideration - Full DTT$/i.test(type);
    const trustee = type === 'Foreclosure' && /^Trustee Sale/i.test(reason);
    const probate = type === 'Probate Transfer' && positiveInteger(row.DTTSalePrice);
    // Reappraisal transfer types explicitly establish a transfer even
    // on older records with no reason or instrument in the assessor feed.
    const reappraisal = /^(?:Reappraisal Transfer - No DTT|Less Liens - Reappraisal Transfers Less Liens DTT)$/i.test(type);
    const otherTransfer = /^(?:Excluded Transfer (?:- No DTT|with DTT)|Judicial Decree or Affidavit|Affidavit of Death of Spouse)$/i.test(type)
      && /^(?:Good Transfer|Partial Interest Transfer|Interspousal Transfer|Parent-Child Transfer|Joint Tenancy Transfer)\b/i.test(reason);
    const indicatedSale = row.VerificationCodeDesc?.trim() === 'Single Parcel Sale, Unverified' &&
      positiveInteger(row.DTTSalePrice);
    if (!full && !trustee && !probate && !reappraisal && !otherTransfer && !indicatedSale) continue;
    const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row.RecordingDate);
    if (!date) throw Error('Sale missing recording date');
    const sale = { ownership_transfer_date: date[3] + '-' + date[1] + '-' + date[2] };
    // DTT indicates consideration, except where liens are deducted or
    // multiple parcels share a price. Assessed value is never a sale price.
    if ((full || trustee || probate || indicatedSale) && row.NumberOfParcels === '1' && positiveInteger(row.DTTSalePrice))
      sale.purchase_price_amount = Number(row.DTTSalePrice);
    if (probate) sale.sale_type = 'ProbateSale';
    if (full && reason === 'Good Transfer - Typical Change in Ownership') sale.sale_type = 'TypicallyMotivated';
    const key = JSON.stringify([row.DocumentNumber, sale]);
    if (seen.has(key)) continue;
    seen.add(key);
    sales.push({ full, sale });
  }
  if (!sales.length) throw Error('No documented transfers in assessor history');
  sales.sort((a, b) => Number(b.full) - Number(a.full) ||
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date));
  for (const [i, { sale }] of sales.entries()) {
    const name = i ? 'sales_history_' + (i + 1) : 'sales_history';
    await writeJson(name, sale);
    await link('sales_history_has_source_http_request', name, history);
    if (!i) {
      await link('property_has_sales_history', 'property', name);
      await link('sales_history_has_file', name, 'file');
    }
  }
}
