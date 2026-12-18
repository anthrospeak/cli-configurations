import * as cheerio from 'cheerio';

// Parse the complete situs. Never publish a ZIP-only address or fold an
// unrecognized secondary identifier into the street or city.
function parseSitus(raw) {
  const directions = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
  const value = raw.trim().toUpperCase().replace(/\s+/g, ' ').replace(/\.(?=[ ,])/g, '')
    .replace(/^(\d+[A-Z]?) (NORTH|SOUTH|EAST|WEST) /, (_, n, d) => n + ' ' + directions[d] + ' ');
  const suffixes = {
    RD: 'Rd', ROAD: 'Rd', DR: 'Dr', DRIVE: 'Dr', LN: 'Ln', LANE: 'Ln',
    ST: 'St', STREET: 'St', AVE: 'Ave', AVENUE: 'Ave', CT: 'Ct', COURT: 'Ct',
    PL: 'Pl', PLACE: 'Pl', CIR: 'Cir', CIRCLE: 'Cir', WAY: 'Way',
    TRL: 'Trl', TRAIL: 'Trl', HWY: 'Hwy', HIGHWAY: 'Hwy', BLVD: 'Blvd',
    BOULEVARD: 'Blvd', PKWY: 'Pkwy', PARKWAY: 'Pkwy', TER: 'Ter',
    TERRACE: 'Ter', LOOP: 'Loop', PATH: 'Path', RUN: 'Run', SQ: 'Sq', PASS: 'Pass',
  };
  const street = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9.'-]+(?: [A-Z0-9.'-]+)*?) (RD|ROAD|DR|DRIVE|LN|LANE|ST|STREET|AVE|AVENUE|CT|COURT|PL|PLACE|CIR|CIRCLE|WAY|TRL|TRAIL|HWY|HIGHWAY|BLVD|BOULEVARD|PKWY|PARKWAY|TER|TERRACE|LOOP|PATH|RUN|SQ|PASS)\b(?: ([NS][EW]?|[EW]))?(?:,? (?:# ?|(?:UNIT|APT|STE|SUITE|SPACE|LOT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?,? ([A-Z][A-Z '-]*),? AZ (8[56]\d{3})(?:-(\d{4}))?$/.exec(value);
  if (!street || /^0+[A-Z]?$/.test(street[1]) || !suffixes[street[4]] ||
      !/[A-Z0-9]/.test(street[3]) ||
      /\b(?:UNKNOWN|UNASSIGNED|NONE|TBD|UNIT|APT|STE|SUITE|SPACE|LOT|BLDG|BUILDING|APARTMENT|TRLR|[NS][EW]?|[EW])\b/.test(street[3] + ' ' + street[7]) ||
      street[7].split(' ').some(word => suffixes[word])) {
    throw Error('Missing or ambiguous Pinal situs street, unit or city');
  }
  return {
    county_name: 'Pinal',
    country_code: 'US',
    state_code: 'AZ',
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffixes[street[4]],
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    city_name: street[7],
    postal_code: street[8],
    plus_four_postal_code: street[9] || null,
    route_number: null,
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const { name, request } = captures[0] || {};
  const endpoint = 'https://app1.pinal.gov/Search/Parcel-Details.aspx';
  const ids = request?.multiValueQueryString?.parcel_ID;
  if (captures.length !== 1 || name !== 'parcel-detail' || request.method !== 'GET' ||
      request.url !== endpoint || !Array.isArray(ids) || ids.length !== 1 ||
      Object.keys(request.multiValueQueryString).length !== 1) {
    throw Error('Expected one Pinal Assessor detail capture');
  }
  const $ = cheerio.load(await readCapture(name));
  const form = $('form[id="form1"]');
  function field(id) {
    const nodes = form.find('[id="' + id + '"]');
    if (nodes.length > 1) throw Error('Ambiguous assessor field ' + id);
    return nodes;
  }
  const text = id => field(id).text().trim();
  const value = id => /^(N\/A|Not Given|)$/i.test(text(id)) ? null : text(id);
  const number = text('lblParcelNum');
  const apn = number.replace(/-/g, '').toUpperCase();
  if (form.length !== 1 || !/^(?:\d{8}|\d{3}-\d{2}-\d{3})[A-Z0-9]$/i.test(number) ||
      apn !== ids[0] || form.attr('action') !== './Parcel-Details.aspx?parcel_ID=' + apn ||
      (field('hfCopy').length && field('hfCopy').attr('value') !== endpoint + '?parcel_ID=' + apn)) {
    throw Error('Missing or conflicting assessor parcel');
  }

  const situs = text('lblPropAddress');
  const map = field('hlAddressLocation').attr('href');
  if (map && map.startsWith('https://www.google.com/maps?q=') &&
      decodeURIComponent(map.split('?q=')[1]).trim().toUpperCase() !== situs.toUpperCase()) {
    throw Error('Conflicting property location');
  }
  const address = parseSitus(situs);
  const selected = field('ddlTaxYear').find('option[selected]');
  const year = selected.text().trim();
  const assessmentYear = selected.length === 1 && /^[1-9]\d{3}$/.test(year) &&
    selected.attr('value') === year ? Number(year) : null;

  const items = [];
  const table = field('gvImps');
  if (table.length) {
    const headers = [];
    table.find('th').each((_, cell) => headers.push($(cell).text().trim().toUpperCase()));
    if (headers.join('|') !== 'IMP|ITEM|CONST YEAR|GRND FLR PERIM|STORIES|TOTAL SQ. FT.') {
      throw Error('Unexpected improvements table');
    }
    table.find('tr').each((_, row) => {
      const cells = $(row).children('td');
      if (!cells.length) return;
      const number = cells.eq(0).text().trim();
      if (cells.length !== 6 || !/^[1-9]\d*$/.test(number) || items.some(item => item.number === number)) {
        throw Error('Ambiguous improvement row');
      }
      items.push({
        number,
        item: cells.eq(1).text().trim(),
        year: cells.eq(2).text().trim(),
        stories: cells.eq(4).text().trim(),
      });
    });
  }
  const buildings = items.filter(({ item }) => /^(Single Family Residential|Apartment|Duplex|Commercial Building)$/i.test(item));
  // The parcel is independently identified even when the inventory doesn't
  // identify one particular building. Never treat a yard item as a house.
  const building = buildings.length === 1 ? buildings[0] : null;
  const property = {
    parcel_identifier: apn,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: value('lblPropDesc'),
    subdivision: value('lblSubdivision'),
  };
  if (building && /^[1-9]\d{3}$/.test(building.year) && Number(building.year) <= assessmentYear) {
    property.property_structure_built_year = Number(building.year);
  }
  if (building && /residential|apartment|duplex/i.test(building.item)) property.property_usage_type = 'Residential';

  const survey = /^(\d+)\/(\d+[NS])\/(\d+[EW])$/.exec(text('lblSTR'));
  const location = {
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    block: value('lblBlock'),
    lot: value('lblLot'),
  };
  if (!survey && !location.block && !location.lot) throw Error('Missing parcel location');

  function amount(id) {
    if (!field(id).closest('#valInfo').length) return null;
    const raw = text(id);
    if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(raw)) return null;
    const number = Number(raw.replace(/[$,]/g, ''));
    return Number.isFinite(number) ? number : null;
  }
  // The selected assessment contains no bill, payments or delinquency data.
  const market = amount('lblFCV');
  const assessed = amount('lblAssessedLPV');
  const areaYear = /[?&]taxyear=(\d{4})(?:&|$)/i.exec(field('hlTaxAreaCode').attr('href') || '');
  if (!assessmentYear || (areaYear && areaYear[1] !== year) || (market === null && assessed === null)) {
    throw Error('Missing assessment year or values, or conflicting tax year');
  }
  const tax = {
    tax_year: assessmentYear,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (market !== null) tax.property_market_value_amount = market;
  if (assessed !== null) tax.property_assessed_value_amount = assessed;

  const link = (type, from, to) => writeRelationship({
    type, from, to, name: 'relationship_' + from + '_' + to,
  });
  async function entity(type, data, name = type) {
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, 'source_http_request');
  }
  const document = input.capture_documents?.[name];
  if (!document) throw Error('Expected embedded assessor capture');
  await writeJson('source_http_request', request);
  await link('source_http_request_has_source_document', 'source_http_request', document);
  await entity('property', property);
  await entity('normalized_address', address);
  await link('property_has_address', 'property', 'normalized_address');
  await entity('location', location);
  await link('property_has_location', 'property', 'location');

  await entity('file', {
    name: 'Pinal County Assessor parcel details ' + apn,
    original_url: request.url + '?parcel_ID=' + apn,
  });
  await link('property_has_file', 'property', 'file');

  await entity('tax', tax);
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');

  // The linked collector is identified by the parcel-specific Treasurer URL.
  // The tax area code identifies a geographic area, not an authority account.
  if (field('hlTaxInfo').attr('href') === 'https://treasurer.pinal.gov/ParcelInquiry?parcelnumber=' + apn) {
    await entity('tax_authority', {
      authority_name: 'Pinal County',
      authority_category: 'County',
      authority_account_identifier: null,
    });
    await link('property_has_tax_authority', 'property', 'tax_authority');
    await link('tax_has_authority', 'tax', 'tax_authority');
  }
}
