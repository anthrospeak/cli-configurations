function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) throw Error('Incomplete address unit');
  if (parts.length > 1) {
    parts[0] = abbreviations[parts[0]] || parts[0];
    const last = parts.length - 1;
    parts[last] = abbreviations[parts[last]] || parts[last];
  }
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

function assessor(input, parcel) {
  const requests = input.captures.captures.filter(c => c.name === 'detail');
  const request = requests[0]?.request;
  const ain = parcel?.AIN;
  const query = request?.multiValueQueryString?.ain;
  if (requests.length !== 1 || request?.method !== 'GET' ||
      request.url !== 'https://portal.assessor.lacounty.gov/api/parceldetail' ||
      typeof ain !== 'string' || !/^\d{10}$/.test(ain) || !Array.isArray(query) ||
      query.length !== 1 || query[0] !== ain ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Assessor parcel identity mismatch');
  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  if (!situs.street_number || /^0+(?:-|$)/.test(situs.street_number) || !situs.street_name ||
      !/[A-Z]/.test(situs.street_name) || /^(?:UNKNOWN|NONE|NULL|N\/A|UNASSIGNED|VACANT|NO (?:SITUS|ADDRESS))$/.test(situs.street_name) ||
      !situs.city_name || !/\sCA$/i.test(parcel.SitusCity.trim()) ||
      (situs.unit_identifier && /^(?:UNKNOWN|N\/A|NONE)$/.test(situs.unit_identifier)))
    throw Error('Incomplete assessor situs');
  return situs;
}

function positiveInteger(value) {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function assessorProperty(parcel) {
  const legal = parcel.LegalDescription?.trim() || null;
  // The assessor identifies a parcel directly. Only classify a building
  // when the data includes measured building area.
  const building = positiveInteger(parcel.SqftMain);
  if (!building && !positiveInteger(parcel.SqftLot) && !/vacant land/i.test(parcel.UseType))
    throw Error('Missing building and land evidence');
  const property = {
    parcel_identifier: parcel.AIN,
    property_legal_description_text: legal,
    property_type: building ? 'Building' : 'LandParcel',
    property_structure_built_year: positiveInteger(parcel.YearBuilt),
    number_of_units: positiveInteger(parcel.NumOfUnits),
    zoning: parcel.ZoningPDB?.trim() || null,
  };
  if (parcel.UseCode1stDigit === 'Residential' || /family residence|apartment/i.test(parcel.UseType))
    property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && property.property_type === 'Building')
    property.build_status = 'Improved';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  return property;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  const ain = parcel.AIN;
  const request = name => input.captures.captures.find(c => c.name === name).request;
  const situs = assessor(input, parcel);
  const selector = input.captures.request_identifier;
  if (selector && selector.replace(/-/g, '') !== ain) throw Error('Parcel selector mismatch');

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

  const data = JSON.parse(await readCapture('history'));
  const historyRequest = request('history');
  const query = historyRequest.multiValueQueryString?.ain;
  if (input.captures.captures.filter(c => c.name === 'history').length !== 1 ||
      historyRequest.method !== 'GET' || historyRequest.url !== 'https://portal.assessor.lacounty.gov/api/parcel_ownershiphistory' ||
      !Array.isArray(query) || query.length !== 1 || query[0] !== ain || data.AIN !== ain ||
      !Array.isArray(data.Parcel_OwnershipHistory) || data.Parcel_OwnershipHistory.some(row =>
        [row.AIN, row.ain, row.APN, row.apn].some(id => id != null && id !== ain) ||
        (row.SitusStreet && row.SitusStreet.trim().toUpperCase() !== parcel.SitusStreet.trim().toUpperCase()) ||
        (row.SitusUnit && row.SitusUnit.trim().toUpperCase() !== situs.unit_identifier)))
    throw Error('Invalid or conflicting assessor history');
  // Keep the latest full-DTT sale as the single primary relationship.
  // Other documented transfers may establish a date without a purchase price.
  const sales = [];
  const seen = new Set();
  for (const row of data.Parcel_OwnershipHistory) {
    const type = row.DocumentTypeDesc?.trim() || '';
    const reason = row.DocumentReasonCodeDesc?.trim() || '';
    const full = /^Sale for Consideration - Full DTT$/i.test(type);
    const trustee = type === 'Foreclosure' && /^Trustee Sale/i.test(reason);
    const probate = type === 'Probate Transfer';
    // Reappraisal transfer types explicitly establish a transfer even
    // on older records with no reason or instrument in the assessor feed.
    const reappraisal = /^(?:Reappraisal Transfer - No DTT|Less Liens - Reappraisal Transfers Less Liens DTT)$/i.test(type);
    const otherTransfer = /^(?:Excluded Transfer (?:- No DTT|with DTT)|Judicial Decree or Affidavit|Affidavit of Death of Spouse)$/i.test(type)
      && /^(?:Good Transfer|Partial Interest Transfer|Interspousal Transfer|Parent-Child Transfer|Joint Tenancy Transfer)\b/i.test(reason);
    if (!full && !trustee && !probate && !reappraisal && !otherTransfer) continue;
    const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row.RecordingDate);
    if (!date) throw Error('Sale missing recording date');
    const sale = { ownership_transfer_date: date[3] + '-' + date[1] + '-' + date[2] };
    const parsed = new Date(sale.ownership_transfer_date);
    if (!Number.isFinite(parsed.getTime()) || !parsed.toISOString().startsWith(sale.ownership_transfer_date))
      throw Error('Invalid transfer date');
    // DTT estimates consideration. It does not document a purchase price
    // or motivation, even for a single parcel with a full tax stamp.
    const key = JSON.stringify([row.DocumentNumber, sale]);
    if (seen.has(key)) continue;
    seen.add(key);
    sales.push({ full, sale });
  }
  if (!sales.length) throw Error('No documented transfers in assessor history');
  sales.sort((a, b) => Number(b.full) - Number(a.full) ||
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date));

  const property = assessorProperty(parcel);
  const detail = await source('detail');
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', detail);

  await writeJson('normalized_address', situs);
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', detail);

  const location = {
    latitude: Number.isFinite(parcel.Latitude) && parcel.Latitude > 0 && parcel.Latitude <= 90 ? parcel.Latitude : null,
    longitude: Number.isFinite(parcel.Longitude) && parcel.Longitude < 0 && parcel.Longitude >= -180 ? parcel.Longitude : null,
    township: null, range: null, section: null,
    block: /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(parcel.LegalDescription)?.[1] || null,
  };
  await writeJson('location', location);
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', detail);

  const history = await source('history');
  const url = request('history').url + '?ain=' + ain;
  await writeJson('file', { name: url.split('/').pop().split('?')[0] + '.json', original_url: url });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', history);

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
