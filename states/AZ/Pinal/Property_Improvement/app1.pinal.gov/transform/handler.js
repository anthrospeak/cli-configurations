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

  // These are numbered assessor improvements. Their numbers are not
  // permit IDs, and a construction year is not an exact completion date.
  const types = {
    'Single Family Residential': 'ResidentialConstruction',
    'Residential Yard Improvements': 'SiteDevelopment',
    'Commercial Yard Improvements': 'SiteDevelopment',
    'Commercial Building': 'CommercialConstruction',
    'Swimming Pool': 'PoolSpaInstallation',
    'Mobile Home': 'MobileHomeRV',
    'Detached Garage': 'GeneralBuilding',
  };
  const improvements = [];
  $('#gvImps tr').each((_, row) => {
    const cells = $(row).find('td');
    if (cells.length !== 6) return;
    const number = cells.eq(0).text().trim();
    const item = cells.eq(1).text().trim();
    if (/^\d+$/.test(number) && Object.hasOwn(types, item)) {
      improvements.push({ number, type: types[item] });
    }
  });
  if (!improvements.length) throw Error('No recognized assessor improvements');
  await entity('parcel', { parcel_identifier: apn });
  for (const { number, type } of improvements) {
    const name = 'property_improvement_' + number;
    await entity('property_improvement', {
      improvement_type: type,
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    }, name);
    await link('property_has_property_improvement', 'property', name);
    // The group permits only one direct parcel and address edge.
    if (number === improvements[0].number) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
  }
}
