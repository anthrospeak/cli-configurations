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
  const assessmentYear = selected.length === 1 && /^[1-9]\d{3}$/.test(year) &&
    selected.attr('value') === year ? Number(year) : null;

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

  // Read optional trailing fields before any writes so duplicate DOM IDs never leave partial output.
  const parcelSizeField = readField('lblParcelSize');
  if (!parcelSizeField.ok) return rejectWith(parcelSizeField.reason);
  const sizeIndicatorField = readField('lblSizeIndicator');
  if (!sizeIndicatorField.ok) return rejectWith(sizeIndicatorField.reason);
  const ownerField = readField('lblOwner1');
  if (!ownerField.ok) return rejectWith(ownerField.reason);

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

  await entity('parcel', { parcel_identifier: apn });
  await link('property_has_parcel', 'property', 'parcel');

  // The legal description sometimes gives exact lot area alongside rounded acres.
  const legalArea = /\b(\d{1,3}(?:,\d{3})+|\d+) SQ\.? FT\.? (\d+(?:\.\d+)?) AC\.?$/i.exec(property.property_legal_description_text);
  const acres = parcelSizeField.text;
  if (/^acres?$/i.test(sizeIndicatorField.text) && /^\d+(\.\d+)?$/.test(acres) && Number(acres) > 0) {
    const sqft = legalArea && Number(legalArea[1].replace(/,/g, ''));
    const consistent = sqft > 0 && Number(legalArea[2]) === Number(acres) &&
      Math.abs(sqft / 43560 - Number(acres)) <= 0.005;
    const lotAcres = consistent ? sqft / 43560 : Number(acres);
    await entity('lot', {
      lot_size_acre: Number(acres),
      lot_type: !consistent && lotAcres === 0.25 ? null :
        lotAcres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: consistent ? sqft : null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
  }

  // Only unambiguous corporate owners. Personal names here are unstructured.
  const owner = nullable(ownerField.text);
  if (owner && /^[A-Z0-9 .,'&-]+\b(?:LLC|INC\.?|CORPORATION|LTD\.?)$/i.test(owner)) {
    await entity('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
  }

  // The table gives stories for this dwelling, but no finish or unit count.
  if (building?.item === 'Single Family Residential' && /^[1-9]\d*(?:\.\d+)?$/.test(building.stories)) {
    await entity('structure', {
      number_of_stories: Number(building.stories),
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    });
    await link('property_has_structure', 'property', 'structure');
  }
}
