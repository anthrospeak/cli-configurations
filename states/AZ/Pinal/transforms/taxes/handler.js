import * as cheerio from 'cheerio';

const REJECT_REASONS = new Set([
  'MISSING_ASSESSOR_FORM',
  'DUPLICATE_ASSESSOR_FORM',
  'AMBIGUOUS_ASSESSOR_FIELD',
  'MISSING_PARCEL_IDENTIFIER',
  'INVALID_PARCEL_IDENTIFIER',
  'PARCEL_IDENTIFIER_MISMATCH',
  'CONFLICTING_PARCEL_FORM_ACTION',
  'CONFLICTING_PARCEL_COPY_URL',
  'CONFLICTING_PROPERTY_LOCATION',
  'MISSING_SITUS_ADDRESS',
  'NO_HOUSE_NUMBER',
  'INVALID_SITUS_ADDRESS',
  'UNEXPECTED_IMPROVEMENTS_TABLE',
  'AMBIGUOUS_IMPROVEMENT_ROW',
  'MISSING_PARCEL_LOCATION',
  'MISSING_TAX_YEAR',
  'CONFLICTING_TAX_YEAR',
  'MISSING_TAX_VALUATION',
]);

function decodeQueryParam(raw) {
  try {
    return { ok: true, value: decodeURIComponent(raw) };
  } catch {
    return { ok: false };
  }
}

// Parse the complete situs. Never publish a ZIP-only address or fold an
// unrecognized secondary identifier into the street or city.
function parseSitus(raw) {
  const directions = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
  const value = raw.trim().toUpperCase().replace(/\s+/g, ' ').replace(/\.(?=[ ,])/g, '')
    .replace(/^(\d+[A-Z]?) (NORTH|SOUTH|EAST|WEST) /, (_, n, d) => n + ' ' + directions[d] + ' ');
  if (!value || /^(?:N\/A|NOT GIVEN)$/.test(value)) {
    return { ok: false, reason: 'MISSING_SITUS_ADDRESS' };
  }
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
    if (!/^\d+[A-Z]?(?: |$)/.test(value) || /^0+[A-Z]?(?: |$)/.test(value)) {
      return { ok: false, reason: 'NO_HOUSE_NUMBER' };
    }
    return { ok: false, reason: 'INVALID_SITUS_ADDRESS' };
  }
  return {
    ok: true,
    value: {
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
    },
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  function rejectWith(reason) {
    if (!REJECT_REASONS.has(reason)) {
      throw Error('Unexpected Pinal rejection reason');
    }
    return reject(reason);
  }

  const captures = input?.captures?.captures;
  if (!Array.isArray(captures) || captures.length !== 1) {
    throw Error('Expected one Pinal Assessor detail capture');
  }
  const { name, request } = captures[0] || {};
  const endpoint = 'https://app1.pinal.gov/Search/Parcel-Details.aspx';
  const query = request?.multiValueQueryString;
  const ids = query?.parcel_ID;
  if (name !== 'parcel-detail' || !request || typeof request !== 'object' || Array.isArray(request) ||
      request.method !== 'GET' || request.url !== endpoint ||
      !query || typeof query !== 'object' || Array.isArray(query) ||
      Object.keys(query).length !== 1 || !Array.isArray(ids) || ids.length !== 1 ||
      typeof ids[0] !== 'string' || !/^\d{8}[A-Z0-9]$/.test(ids[0])) {
    throw Error('Expected one Pinal Assessor detail capture');
  }
  const document = input.capture_documents?.[name];
  if (typeof document !== 'string' || !document) {
    throw Error('Expected embedded assessor capture');
  }
  const html = await readCapture(name);
  if (typeof html !== 'string') {
    throw Error('Expected HTML assessor capture');
  }

  const $ = cheerio.load(html);
  const form = $('form[id="form1"]');
  if (form.length === 0) return rejectWith('MISSING_ASSESSOR_FORM');
  if (form.length > 1) return rejectWith('DUPLICATE_ASSESSOR_FORM');

  function readField(id) {
    const nodes = form.find('[id="' + id + '"]');
    if (nodes.length > 1) return { ok: false, reason: 'AMBIGUOUS_ASSESSOR_FIELD' };
    return { ok: true, nodes, text: nodes.text().trim() };
  }
  const nullable = raw => /^(N\/A|Not Given|)$/i.test(raw) ? null : raw;

  const parcelField = readField('lblParcelNum');
  if (!parcelField.ok) return rejectWith(parcelField.reason);
  const copyField = readField('hfCopy');
  if (!copyField.ok) return rejectWith(copyField.reason);

  const number = parcelField.text;
  if (!number) return rejectWith('MISSING_PARCEL_IDENTIFIER');
  if (!/^(?:\d{8}|\d{3}-\d{2}-\d{3})[A-Z0-9]$/i.test(number)) {
    return rejectWith('INVALID_PARCEL_IDENTIFIER');
  }
  const apn = number.replace(/-/g, '').toUpperCase();
  if (apn !== ids[0]) return rejectWith('PARCEL_IDENTIFIER_MISMATCH');
  if (form.attr('action') !== './Parcel-Details.aspx?parcel_ID=' + apn) {
    return rejectWith('CONFLICTING_PARCEL_FORM_ACTION');
  }
  if (copyField.nodes.length && copyField.nodes.attr('value') !== endpoint + '?parcel_ID=' + apn) {
    return rejectWith('CONFLICTING_PARCEL_COPY_URL');
  }

  const situsField = readField('lblPropAddress');
  if (!situsField.ok) return rejectWith(situsField.reason);
  const mapField = readField('hlAddressLocation');
  if (!mapField.ok) return rejectWith(mapField.reason);

  const situs = situsField.text;
  const map = mapField.nodes.attr('href');
  if (map && map.startsWith('https://www.google.com/maps?q=')) {
    const decoded = decodeQueryParam(map.split('?q=')[1]);
    if (!decoded.ok || decoded.value.trim().toUpperCase() !== situs.toUpperCase()) {
      return rejectWith('CONFLICTING_PROPERTY_LOCATION');
    }
  }
  const addressRes = parseSitus(situs);
  if (!addressRes.ok) return rejectWith(addressRes.reason);
  const address = addressRes.value;

  const taxYearField = readField('ddlTaxYear');
  if (!taxYearField.ok) return rejectWith(taxYearField.reason);
  const selected = taxYearField.nodes.find('option[selected]');
  const year = selected.text().trim();
  const selectedValue = selected.attr('value');
  const yearTextValid = selected.length === 1 && /^[1-9]\d{3}$/.test(year);
  const assessmentYear = yearTextValid && selectedValue === year ? Number(year) : null;

  const items = [];
  const tableField = readField('gvImps');
  if (!tableField.ok) return rejectWith(tableField.reason);
  const table = tableField.nodes;
  if (table.length) {
    const headers = [];
    table.find('th').each((_, cell) => headers.push($(cell).text().trim().toUpperCase()));
    if (headers.join('|') !== 'IMP|ITEM|CONST YEAR|GRND FLR PERIM|STORIES|TOTAL SQ. FT.') {
      return rejectWith('UNEXPECTED_IMPROVEMENTS_TABLE');
    }
    for (const row of table.find('tr').toArray()) {
      const cells = $(row).children('td');
      if (!cells.length) continue;
      const itemNumber = cells.eq(0).text().trim();
      if (cells.length !== 6 || !/^[1-9]\d*$/.test(itemNumber) || items.some(item => item.number === itemNumber)) {
        return rejectWith('AMBIGUOUS_IMPROVEMENT_ROW');
      }
      items.push({
        number: itemNumber,
        item: cells.eq(1).text().trim(),
        year: cells.eq(2).text().trim(),
        stories: cells.eq(4).text().trim(),
      });
    }
  }

  const propDescField = readField('lblPropDesc');
  if (!propDescField.ok) return rejectWith(propDescField.reason);
  const subdivisionField = readField('lblSubdivision');
  if (!subdivisionField.ok) return rejectWith(subdivisionField.reason);

  const buildings = items.filter(({ item }) => /^(Single Family Residential|Apartment|Duplex|Commercial Building)$/i.test(item));
  // The parcel is independently identified even when the inventory doesn't
  // identify one particular building. Never treat a yard item as a house.
  const building = buildings.length === 1 ? buildings[0] : null;
  const property = {
    parcel_identifier: apn,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: nullable(propDescField.text),
    subdivision: nullable(subdivisionField.text),
  };
  if (building && /^[1-9]\d{3}$/.test(building.year) && Number(building.year) <= assessmentYear) {
    property.property_structure_built_year = Number(building.year);
  }
  if (building && /residential|apartment|duplex/i.test(building.item)) property.property_usage_type = 'Residential';

  const strField = readField('lblSTR');
  if (!strField.ok) return rejectWith(strField.reason);
  const blockField = readField('lblBlock');
  if (!blockField.ok) return rejectWith(blockField.reason);
  const lotField = readField('lblLot');
  if (!lotField.ok) return rejectWith(lotField.reason);

  const survey = /^(\d+)\/(\d+[NS])\/(\d+[EW])$/.exec(strField.text);
  const location = {
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    block: nullable(blockField.text),
    lot: nullable(lotField.text),
  };
  if (!survey && !location.block && !location.lot) return rejectWith('MISSING_PARCEL_LOCATION');

  function parseValuationAmount(fieldResult) {
    if (!fieldResult.nodes.closest('#valInfo').length) return null;
    const raw = fieldResult.text;
    if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(raw)) return null;
    const val = Number(raw.replace(/[$,]/g, ''));
    return Number.isFinite(val) ? val : null;
  }

  const fcvField = readField('lblFCV');
  if (!fcvField.ok) return rejectWith(fcvField.reason);
  const assessedField = readField('lblAssessedLPV');
  if (!assessedField.ok) return rejectWith(assessedField.reason);
  const taxAreaField = readField('hlTaxAreaCode');
  if (!taxAreaField.ok) return rejectWith(taxAreaField.reason);
  const taxInfoField = readField('hlTaxInfo');
  if (!taxInfoField.ok) return rejectWith(taxInfoField.reason);

  // The selected assessment contains no bill, payments or delinquency data.
  const market = parseValuationAmount(fcvField);
  const assessed = parseValuationAmount(assessedField);
  const areaYear = /[?&]taxyear=(\d{4})(?:&|$)/i.exec(taxAreaField.nodes.attr('href') || '');
  if (selected.length > 1 || (yearTextValid && selectedValue !== year)) return rejectWith('CONFLICTING_TAX_YEAR');
  if (!assessmentYear) return rejectWith('MISSING_TAX_YEAR');
  if (areaYear && areaYear[1] !== year) return rejectWith('CONFLICTING_TAX_YEAR');
  if (market === null && assessed === null) return rejectWith('MISSING_TAX_VALUATION');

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
  async function entity(type, data, entityName = type) {
    await writeJson(entityName, data);
    await link(type + '_has_source_http_request', entityName, 'source_http_request');
  }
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
  if (taxInfoField.nodes.attr('href') === 'https://treasurer.pinal.gov/ParcelInquiry?parcelnumber=' + apn) {
    await entity('tax_authority', {
      authority_name: 'Pinal County',
      authority_category: 'County',
      authority_account_identifier: null,
    });
    await link('property_has_tax_authority', 'property', 'tax_authority');
    await link('tax_has_authority', 'tax', 'tax_authority');
  }
}
