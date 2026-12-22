// County of Los Angeles, Assessor Parcel Data (Rolls 2021 - 2025).
// Ordered columns are significant. "Zip Code" occurs at positions 0 and 46.
const ROLL = 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_2021_2025.zip';
const HEADER = 'Zip Code,City Tax Rate Area,AIN,Roll Year,Tax Rate Area Code,Assessor ID,Property Location,Property Use Type,Property Use Code,Use Code 1st Digit,Use Code 2nd Digit,Use Code 3rd Digit,Use Code 4th Digit,Number of Buildings,Year Built,Effective Year,Square Footage,Number of Bedrooms,Number of Bathrooms,Number of Units,Recording Date,Land Value,Land Base Year,Improvement Value,Improvement Base Year,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Property taxable?,Total Value,Total Exemption,Taxable Value,Classification,Region Number,Cluster Code,Parcel Legal Description,Address House Number,Address House Number Fraction,Direction,Street,Unit Number,City,Zip Code,Row ID,Location Latitude,Location Longitude,OBJECTID';

function fields(line) {
  // The archive has one physical line per parcel-year. Reject malformed quotes.
  const values = [];
  const cell = /(?:"((?:""|[^"])*)"|([^",]*))(?:,|$)/y;
  let i = 0;
  while (i < line.length) {
    cell.lastIndex = i;
    const match = cell.exec(line);
    if (!match || cell.lastIndex <= i) return null;
    values.push((match[1] === undefined ? match[2] : match[1].replace(/""/g, '"')).trim());
    i = cell.lastIndex;
  }
  return values.length === 51 && !line.endsWith(',') ? values : null;
}

function checkRoll(raw, ain) {
  const lines = raw.split(/\r?\n/);
  if (lines.pop() !== '' || lines.shift() !== HEADER || !lines.length || lines.length > 5) return null;
  const rows = lines.map(fields);
  for (const [i, r] of rows.entries()) {
    if (!r || r[2] !== ain || !/^202[1-5]$/.test(r[3]) ||
        (!i ? r[3] !== '2025' : r[3] >= rows[i - 1][3]) ||
        r[5] !== ain.slice(0, 4) + '-' + ain.slice(4, 7) + '-' + ain.slice(7) ||
        r[47] !== r[3] + ain || !/^\d+$/.test(r[50])) return null;
  }
  return rows;
}

function address(street, city, zip) {
  if (typeof street !== 'string' || (city != null && typeof city !== 'string')) return null;
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) return null;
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
function parcelDetail(r) {
  const postal = /^(\d{5})(?:-\d{4})?$/.exec(r[0] || r[46]);
  if (!/^[1-9]\d*$/.test(r[40]) || r[41] || !/^(?:N|NE|NW|S|SE|SW|W|E)?$/.test(r[42]) ||
      !r[43] || !/^.+ CA$/.test(r[45]) || !postal || (r[46] && r[46] !== postal[1])) return null;
  const unit = r[44].replace(/^(?:(?:UNIT|APT|APARTMENT|STE|SUITE|NO\.?)\s+|#\s*)/i, '').trim();
  if (r[44] && !/^[A-Z0-9][A-Z0-9-]*$/i.test(unit)) return null;
  const situs = address([r[40], r[42], r[43], unit && '#' + unit].filter(Boolean).join(' '), r[45], r[0] || r[46]);
  if (!situs?.street_name || !/[A-Z]/.test(situs.street_name) ||
      /^(?:UNKNOWN|NONE|NULL|N\/A|UNASSIGNED|VACANT|NO (?:SITUS|ADDRESS))$/.test(situs.street_name) ||
      !situs.city_name || (situs.unit_identifier || '') !== unit.toUpperCase()) return null;
  const positive = v => /^\d+$/.test(v) && Number.isSafeInteger(+v) && +v > 0 ? +v : null;
  const building = positive(r[16]);
  if (!building && r[7] !== 'VAC') return null;
  const legal = r[39] || null;
  const property = {
    parcel_identifier: r[2], property_legal_description_text: legal,
    property_type: building ? 'Building' : 'LandParcel',
    property_structure_built_year: positive(r[14]), number_of_units: positive(r[19]), zoning: null,
  };
  if (r[9] === 'Residential' || /family residence|apartment/i.test(r[10])) property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && building) property.build_status = 'Improved';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  const location = {
    latitude: +r[48] > 0 && +r[48] <= 90 ? +r[48] : null,
    longitude: +r[49] < 0 && +r[49] >= -180 ? +r[49] : null,
    township: null, range: null, section: null,
    block: /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
  };
  return { property, situs, location };
}

function assessment(r) {
  const amounts = [21, 23, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35];
  if (amounts.some(i => !/^\d+$/.test(r[i]) || !Number.isSafeInteger(+r[i])) ||
      +r[21] + +r[23] !== +r[25] || +r[25] + +r[28] + +r[30] !== +r[33] ||
      +r[26] + +r[27] + +r[29] + +r[31] !== +r[34] || +r[33] - +r[34] !== +r[35]) return null;
  const tax = {
    tax_year: Number(r[3]), property_land_amount: +r[21], property_building_amount: +r[23],
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  };
  // As in the direct path, keep personal property and fixture amounts out of real-property totals.
  if (!+r[28] && !+r[30]) {
    tax.property_assessed_value_amount = +r[25];
    if (!+r[29] && !+r[31]) {
      tax.property_exemption_amount = +r[34];
      tax.property_taxable_value_amount = +r[35];
    }
  }
  return tax;
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const caps = input.captures?.captures;
  const request = caps?.[0]?.request;
  const ain = input.parcel?.parcel_identifier;
  if (caps?.length !== 1 || caps[0].name !== 'annual_roll' || request?.method !== 'GET' ||
      request.url !== ROLL || request.multiValueQueryString || typeof ain !== 'string' || !/^\d{10}$/.test(ain))
    return reject('INVALID_SOURCE_EVIDENCE');
  const provenance = caps[0].provenance;
  const assembly = input.captures.assembly;
  if (input.captures.request_identifier !== ain || assembly?.record_key !== ain ||
      assembly.dataset !== 'parcel_rolls' || assembly.assembler !== 'roll_by_ain' ||
      provenance?.kind !== 'extract' || provenance.source_id !== 'roll_2021_2025' ||
      provenance.original_name !== 'roll' || provenance.member !== 'Parcel_Data_0.csv' ||
      provenance.selector !== 'AIN=' + ain || provenance.original_request?.url !== ROLL ||
      provenance.original_request?.method !== 'GET')
    return reject('INVALID_SOURCE_EVIDENCE');
  const rows = checkRoll(await readCapture('annual_roll'), ain);
  const lines = provenance.lines;
  if (!rows || !Array.isArray(lines) || lines[0] !== 1 || lines.length !== rows.length + 1 ||
      lines.some(line => !Number.isSafeInteger(line) || line < 1) || new Set(lines).size !== lines.length)
    return reject('INVALID_SOURCE_EVIDENCE');
  const detail = parcelDetail(rows[0]);
  if (!detail) return reject('MISSING_OR_AMBIGUOUS_PARCEL_DETAIL');
  const taxes = rows.map(assessment);
  if (taxes.some(t => !t)) return reject('INCONSISTENT_ANNUAL_ROLL');
  const source = 'source_http_request_annual_roll';
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  const evidence = (entity, name) => link(entity + '_has_source_http_request', name, source);
  await writeJson(source, request);
  if (input.capture_documents?.annual_roll)
    await link('source_http_request_has_source_document', source, input.capture_documents.annual_roll);
  await writeJson('property', detail.property);
  await evidence('property', 'property');
  await writeJson('normalized_address', detail.situs);
  await link('property_has_address', 'property', 'normalized_address');
  await evidence('normalized_address', 'normalized_address');
  await writeJson('location', detail.location);
  await link('property_has_location', 'property', 'location');
  await evidence('location', 'location');
  await writeJson('file', { name: ROLL.split('/').pop(), original_url: ROLL });
  await link('property_has_file', 'property', 'file');
  await evidence('file', 'file');
  for (const tax of taxes) {
    const name = 'tax_' + tax.tax_year;
    await writeJson(name, tax);
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file');
    await evidence('tax', name);
  }
}
