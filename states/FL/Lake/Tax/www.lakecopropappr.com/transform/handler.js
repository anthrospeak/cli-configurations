import { load } from 'cheerio';

// The request identifies the capture. Parcel facts must agree in both response bodies.
function verifyRequest(input, name, id, key) {
  const matches = input.captures.captures.filter((c) => c.name === name);
  const request = matches[0]?.request;
  const urls = {
    appraiser: 'https://www.lakecopropappr.com/property-details.aspx',
    parcel: 'https://gis.lakecountyfl.gov/lakegis/rest/services/InteractiveMap/MapServer/20/query',
    permits:
      'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query',
  };
  const query = request?.multiValueQueryString;
  const values = name === 'appraiser' ? query?.AltKey : query?.where;
  if (
    matches.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== urls[name] ||
    !Array.isArray(values) ||
    values.length !== 1 ||
    values[0] !== (name === 'appraiser' ? key : "ParcelNumber='" + id + "'")
  )
    throw Error('Mismatched Lake source request for ' + name);
}

function readSitus($) {
  const situs = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Location:')
    .next();
  const parts = (situs.html() || '')
    .split(/<br\s*\/?>/i)
    .map((line) => load(line).text().trim().toUpperCase().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = parts[1]?.match(/^([A-Z][A-Z .'\-]*?),?\s+FL,?\s*(\d{5})(?:-(\d{4}))?$/);
  if (situs.length !== 1 || parts.length !== 2 || !city)
    throw Error('Expected one Florida property location with city and ZIP');
  const tokens = parts[0].replace(/#(?=[A-Z0-9])/g, '# ').split(' ');
  const number = tokens.shift();
  const marker = /^(?:UNIT|APT|APARTMENT|SUITE|STE|#|BLDG|LOT|NO)\.?$/;
  const unitAt = tokens.findIndex((t, i) => i > 0 && marker.test(t));
  let unit = unitAt > 0 ? tokens.splice(unitAt).slice(1).join(' ') : null;
  // Only use a bare trailing identifier when the legal description corroborates it.
  const legal = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Description:')
    .next()
    .text()
    .toUpperCase();
  const condo = /\b(?:CONDO|CONDOMINIUM)\b/.test(legal);
  const units = [...legal.matchAll(/\bUNIT\s+(?:NO\.?\s+|#\s*)?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g)];
  if (condo && units.length) {
    if (!unit && tokens.at(-1) === units[0][1]) unit = tokens.pop();
    if (units.some((m) => m[1] !== unit)) throw Error('Condominium unit and property location disagree');
  }
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'.split(
      ' ',
    );
  if (
    !unit &&
    tokens.length > 2 &&
    /^\d+[A-Z]?$/.test(tokens.at(-1)) &&
    suffixes.some((s) => s.toUpperCase() === tokens.at(-2)) &&
    !/^(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY) /.test(tokens.join(' '))
  )
    throw Error('Ambiguous trailing Lake unit');
  const suffix = suffixes.find((s) => tokens.length > 1 && s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  const street = tokens.join(' ');
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+)?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|REDACTED|PO BOX|NO ADDRESS|VACANT LAND)\b/.test(street) ||
    (unitAt > 0 && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
  )
    throw Error('Incomplete or ambiguous Lake property street or unit');
  return {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'Lake',
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'));
  const field = (label) =>
    $('td.property_field')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .text()
      .trim();
  const id = field('Parcel Number:').replace(/-/g, '');
  const key = field('Alternate Key:');
  const selector = input.captures.request_identifier;
  if (
    !/^\d{6}[A-Z0-9]{12}$/.test(id) ||
    !/^\d+$/.test(key) ||
    (selector != null && selector.replace(/-/g, '').toUpperCase() !== id)
  )
    throw Error('Invalid Lake appraiser identity');
  verifyRequest(input, 'appraiser', id, key);
  const address = readSitus($);
  verifyRequest(input, 'parcel', id, key);
  const lookup = JSON.parse(await readCapture('parcel'));
  const parcel = lookup.features?.[0]?.attributes;
  if (
    lookup.error ||
    lookup.exceededTransferLimit ||
    !Array.isArray(lookup.features) ||
    lookup.features.length !== 1 ||
    parcel?.ParcelNumber !== id ||
    parcel.AltKey !== key
  )
    throw Error('Lake GIS and appraiser parcel identifiers must match');
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const request = input.captures.captures.find((c) => c.name === name)?.request;
    if (!request) throw Error('Missing source request for ' + name);
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const gis = await source('parcel');
  const appraiser = await source('appraiser');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: /^(?:--|N\/A|UNKNOWN)?$/i.test(field('Property Description:'))
      ? null
      : field('Property Description:'),
    // The query returns a parcel. A separately described condominium unit is more specific.
    property_type:
      address.unit_identifier && /\b(?:CONDO|CONDOMINIUM)\b/i.test(field('Property Description:'))
        ? 'Unit'
        : 'LandParcel',
  };
  if (parcel.Vacant === 'Yes') property.build_status = 'VacantLand';
  if (parcel.Vacant === 'No') property.build_status = 'Improved';
  if (parcel.SubdivisionName) property.subdivision = parcel.SubdivisionName;
  if (/^\d{4}$/.test(parcel.YearBuilt) && Number(parcel.YearBuilt) > 0) {
    property.property_structure_built_year = Number(parcel.YearBuilt);
  }
  if (/^(SINGLE FAMILY|MULTI FAMILY|RESIDENTIAL)\b/i.test(parcel.LandUseDescription)) {
    property.property_usage_type = 'Residential';
  }
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', gis);
  await link('property_has_source_http_request', 'property', appraiser);

  await writeJson('normalized_address', address);
  await link('normalized_address_has_source_http_request', 'normalized_address', appraiser);
  await link('property_has_address', 'property', 'normalized_address');
  const legal = property.property_legal_description_text || '';
  const lot = legal.match(/\bLOT\s+([A-Z0-9-]+)(?=\s+(?:BLK|BLOCK|PB|OR[B]?)\b|,|$)/i);
  const block = legal.match(/\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i);
  await writeJson('location', {
    township: parcel.Township || null,
    range: parcel.Range || null,
    section: parcel.Section || null,
    block: block?.[1] || null,
    ...(lot ? { lot: lot[1] } : {}),
  });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', gis);
  if (lot || block) await link('location_has_source_http_request', 'location', appraiser);

  await writeJson('file', {
    name: 'Lake County Property Appraiser record card',
    original_url: 'https://www.lakecopropappr.com/property-details.aspx?AltKey=' + parcel.AltKey,
  });
  await link('property_has_file', 'property', 'file');
  await link('file_has_source_http_request', 'file', appraiser);

  // Only working assessment values. No bill, inferred exemptions or cap losses.
  const table = $('#cphMain_gvEstTax');
  const headers = table
    .find('th')
    .toArray()
    .map((el) => $(el).text().trim())
    .join('|');
  const years = [
    ...$('#estTaxes')
      .text()
      .matchAll(/Values shown are\s+(\d{4})\s+Working Values/gi),
  ];
  const year = years.length === 1 ? years[0][1] : null;
  if (
    table.length &&
    (table.length !== 1 ||
      headers !== 'Tax Authority|Market Value|Assessed Value|Taxable Value|Millage|Estimated Taxes')
  )
    throw Error('Ambiguous Lake assessment table');
  const rows = $('#cphMain_gvEstTax tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .find('td')
        .toArray()
        .map((td) => $(td).text().trim()),
    );
  const countyRows = rows.filter((row) => /^LAKE COUNTY BCC GENERAL FUND$/i.test(row[0]));
  const county = countyRows.length === 1 && countyRows[0].length === 6 ? countyRows[0] : null;
  if (!year || !county) throw Error('Missing Lake assessment year or county tax row');

  function amount(value) {
    if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) throw Error('Invalid appraiser amount');
    const cleaned = value.replace(/[$,]/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) throw Error('Invalid appraiser value');
    return Number(cleaned);
  }
  // The appraiser reports working assessments and estimated taxes, not a final bill.
  const tax = {
    tax_year: Number(year),
    property_market_value_amount: amount(county[1]),
    property_assessed_value_amount: amount(county[2]),
    county_taxable_value_amount: amount(county[3]),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  const school = rows.find((row) => /^SCHOOL BOARD STATE$/i.test(row[0]));
  const municipality = rows.find((row) => /^CITY OF /i.test(row[0]));
  if (school) tax.school_taxable_value_amount = amount(school[3]);
  if (municipality) tax.city_taxable_value_amount = amount(municipality[3]);
  const total = rows.find((row) => /^Total:/i.test(row[4]));
  if (total) tax.millage_rate = amount(total[4].replace(/^Total:\s*/i, ''));
  const districts = rows.filter((r) => r.length === 6 && r[0] && r[1].startsWith('$'));
  const hospital = districts.find((r) => /HOSPITAL DIST/i.test(r[0]));
  if (hospital) tax.hospital_taxable_value_amount = amount(hospital[3]);
  const special = districts.filter((r) => /WATER AUTHORITY|WATER MGMT DIST|\bMSTU\b/i.test(r[0]));
  if (special.length && special.every((r) => r[3] === special[0][3]))
    tax.special_district_taxable_value_amount = amount(special[0][3]);
  const land = $('#cphMain_gvLandData tr')
    .toArray()
    .map((tr) => $(tr).children('td'))
    .filter((row) => row.length === 9);
  if (land.length)
    tax.property_land_amount = land.reduce((sum, row) => sum + amount(row.eq(8).text().trim()), 0);
  const values = $('.property_building')
    .toArray()
    .map(
      (el) =>
        $(el)
          .text()
          .match(/Building Value:\s*(\$[\d,.]+)/i)?.[1],
    );
  if (values.length && values.every(Boolean)) {
    tax.property_building_amount = values.reduce((sum, v) => sum + amount(v), 0);
  }
  if (districts.length && districts.every((r) => r[3] === county[3]))
    tax.property_taxable_value_amount = amount(county[3]);
  const checks = $('.exemptionline')
    .toArray()
    .filter((el) => $(el).find('.exemptioncheckmark').text().trim() === '✓')
    .map((el) => $(el).find('.exemptionname').text().trim().replace(/\s+/g, ' '));
  const homestead = checks.some((s) => /^Homestead Exemption\b/i.test(s));
  const additional = checks.some((s) => /^Additional Homestead Exemption\b/i.test(s));
  function category(name) {
    if (/^CITY OF /i.test(name)) return 'Municipal';
    if (/^SCHOOL BOARD/i.test(name)) return 'School Board';
    if (/HOSPITAL DIST/i.test(name)) return 'Hospital District';
    if (/WATER AUTHORITY|WATER MGMT DIST/i.test(name)) return 'Water District';
    if (/^LAKE COUNTY\b/i.test(name)) return 'County';
    return null;
  }
  await writeJson('tax', tax);
  await link('tax_has_file', 'tax', 'file');
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_source_http_request', 'tax', appraiser);
  for (const [i, row] of districts.entries()) {
    const key = 'tax_authority_' + (i + 1);
    await writeJson(key, {
      authority_name: row[0],
      authority_account_identifier: null,
      authority_category: category(row[0]),
    });
    await link('tax_authority_has_source_http_request', key, appraiser);
    if (row === county) {
      await link('tax_has_authority', 'tax', key);
      await link('property_has_tax_authority', 'property', key);
    }
  }
  for (const [active, type] of [
    [homestead, 'Homestead'],
    [additional, 'Add. Homestead'],
  ]) {
    if (!active) continue;
    const key = type === 'Homestead' ? 'tax_exemption_1' : 'tax_exemption_2';
    await writeJson(key, {
      // The checkmarks have no year or individually assigned dollar values.
      exemption_type: type,
    });
    await link('tax_exemption_has_source_http_request', key, appraiser);
  }
}
