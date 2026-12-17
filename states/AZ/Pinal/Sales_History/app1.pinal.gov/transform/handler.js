import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('parcel-detail'));
  const text = selector => $(selector).text().trim();
  const apn = text('#lblParcelNum').replace(/-/g, '').toUpperCase();
  const request = input.captures.captures.find(c => c.name === 'parcel-detail').request;
  if (!apn || apn !== request.multiValueQueryString?.parcel_ID?.[0]) {
    throw Error('Assessor parcel differs from the request');
  }

  const link = (type, from, to) => writeRelationship({
    type, from, to, name: 'relationship_' + from + '_' + to,
  });
  await writeJson('source_http_request', request);
  const document = input.capture_documents?.['parcel-detail'];
  if (document) await link('source_http_request_has_source_document', 'source_http_request', document);

  async function entity(type, data, name = type) {
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, 'source_http_request');
  }

  const items = [];
  $('#gvImps tr').each((_, row) => {
    const cells = $(row).find('td');
    if (cells.length === 6) items.push({
      item: cells.eq(1).text().trim(),
      year: cells.eq(2).text().trim(),
      area: cells.eq(5).text().trim().replace(/,/g, ''),
    });
  });
  const building = items.find(({ item }) => /single family residential|apartment|duplex|commercial building/i.test(item));
  const value = selector => /^(N\/A|Not Given|)$/i.test(text(selector)) ? null : text(selector);
  const property = {
    parcel_identifier: apn,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: value('#lblPropDesc'),
    subdivision: value('#lblSubdivision'),
  };
  if (building && /^\d{4}$/.test(building.year) && Number(building.year) > 0) {
    property.property_structure_built_year = Number(building.year);
  }
  if (building && /residential|apartment|duplex/i.test(building.item)) property.property_usage_type = 'Residential';
  // Only count a sole dwelling when the remaining rows are yard work.
  // The subdivision's UNIT label is not a count of dwelling units.
  const singleHome = building?.item === 'Single Family Residential' &&
    items.every(row => row === building || row.item === 'Residential Yard Improvements');
  if (singleHome) property.number_of_units = 1;
  const assessmentYear = Number(text('#ddlTaxYear option[selected]'));
  const establishedHome = singleHome && property.property_structure_built_year < assessmentYear &&
    /^\d+$/.test(building.area) && Number(building.area) > 1 &&
    /-(?:Owner Occupied|Rental) Residential$/i.test(text('#lblLandLegalClass'));
  if (establishedHome) property.build_status = 'Improved';
  await entity('property', property);

  // The situs and mailing addresses can differ. Only read the situs.
  const situs = text('#lblPropAddress').toUpperCase().replace(/\s+/g, ' ');
  const parts = /^(.+?),? AZ (\d{5})(?:-(\d{4}))?$/.exec(situs);
  if (!parts) throw Error('No Pinal situs address with Arizona ZIP');
  const address = {
    city_name: null,
    county_name: 'Pinal',
    country_code: 'US',
    state_code: 'AZ',
    postal_code: parts[2],
    plus_four_postal_code: parts[3] || null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  const street = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) (DR|RD|LN|AVE|ST|TRL|CT|CIR|HWY|BLVD|PL|WAY|PKWY|TER|LOOP|PATH|RUN|SQ|PASS)\b(?: ([NS][EW]?|[EW]))?(?: (?:#|UNIT |APT |STE )([\w-]+))?,? ([A-Z '-]+)$/.exec(parts[1]);
  if (street && !/\b(?:[NS][EW]?|[EW])\b/.test(street[3])) {
    address.street_number = street[1];
    address.street_pre_directional_text = street[2] || null;
    address.street_name = street[3];
    address.street_suffix_type = street[4][0] + street[4].slice(1).toLowerCase();
    address.street_post_directional_text = street[5] || null;
    address.unit_identifier = street[6] || null;
    address.city_name = street[7].trim();
  }
  await entity('normalized_address', address);
  await link('property_has_address', 'property', 'normalized_address');
  const survey = /^(\d+)\/(\d+[NS])\/(\d+[EW])$/.exec(text('#lblSTR'));
  await entity('location', {
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    block: value('#lblBlock'),
    lot: value('#lblLot'),
  });
  await link('property_has_location', 'property', 'location');

  await entity('file', {
    name: 'Pinal County Assessor parcel details ' + apn,
    original_url: request.url + '?parcel_ID=' + apn,
  });
  await link('property_has_file', 'property', 'file');

  // The assessor pairs one recording date with the sale amount. Older
  // document links alone do not establish additional sales.
  const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text('#lblRecDate'));
  const price = text('#lblSaleAmt').replace(/[$,]/g, '');
  if (!date || !/^\d+(\.\d{1,2})?$/.test(price) || Number(price) <= 0) {
    throw Error('No priced transfer with a recording date');
  }
  const recorded = date[3] + '-' + date[1] + '-' + date[2];
  if (new Date(recorded).toISOString().slice(0, 10) !== recorded) throw Error('Invalid recording date');
  await entity('sales_history', {
    ownership_transfer_date: recorded,
    purchase_price_amount: Number(price),
  });
  await link('property_has_sales_history', 'property', 'sales_history');
  await link('sales_history_has_file', 'sales_history', 'file');
}
