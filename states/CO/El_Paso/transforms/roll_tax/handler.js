function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

// LOCATION is the assessor's physical address. LOCATIONZIP is GIS-derived,
// not a postal assertion. Preserve the card's street and unit identity.
function situs(value) {
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'El Paso',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  let street = value.trim().toUpperCase().replace(/\s+/g, ' ');
  const unit = street.match(/ (?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/);
  if (unit) {
    address.unit_identifier = unit[1];
    street = street.slice(0, unit.index);
  }
  if (/[#,;/]|\b(?:UNIT|APT|STE|SUITE|BLDG|UNKNOWN|UNASSIGNED|TBD)\b/.test(street))
    return { reason: 'AMBIGUOUS_STREET_OR_UNIT' };
  const parts = street.split(' ');
  if (!/^[1-9]\d*[A-Z]?$/.test(parts[0])) return { reason: 'NO_HOUSE_NUMBER' };
  address.street_number = parts.shift();
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/;
  if (direction.test(parts[0])) address.street_pre_directional_text = parts.shift();
  if (direction.test(parts[parts.length - 1])) address.street_post_directional_text = parts.pop();
  const suffix =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix && parts.length > 1) {
    address.street_suffix_type = suffix;
    parts.pop();
  }
  if (!parts.length || parts.some((s) => direction.test(s)) || !/[A-Z]/.test(parts.join(' ')))
    return { reason: 'INVALID_SITUS_STREET' };
  address.street_name = parts.join(' ');
  return address;
}

function location(legal) {
  return {
    lot: legal?.match(/^LOT\s+([\w-]+)\b/i)?.[1] ?? null,
    block: legal?.match(/\bBL(?:OC)?K\s+([\w-]+)\b/i)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
  };
}

function parcelProperty(row) {
  // The export labels this text as partial. Do not reconstruct extra lines.
  const legal = row.PARTIALLEGAL.trim() || null;
  const property = {
    parcel_identifier: row.PARCEL,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  // Only parse a platted description with an explicit subdivision or filing marker.
  const plat = legal
    ?.replace(/\s+/g, ' ')
    .match(
      /^(?:LOT|TRACT) [\w-]+ (?:BL(?:OC)?K [\w-]+ )?(.+?) (?:SUB(?:DIVISION)?|FIL(?:ING)?)\b/i,
    );
  if (plat) property.subdivision = plat[1];
  if (row.ZONING.trim()) property.zoning = row.ZONING.trim();
  if (row.IMPCOUNT.trim() === '1') {
    if (/^[1-9]\d{3}$/.test(row.YearBlt.trim())) {
      property.property_structure_built_year = Number(row.YearBlt);
      property.build_status = 'Improved';
    }
    if (/^[1-9]\d*$/.test(row.UNITS.trim())) property.number_of_units = Number(row.UNITS);
    if (row.RESSTYLE.trim() === 'MODULAR') property.structure_form = 'Modular';
  }
  if (/^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(row.LANDCODEDESCR.trim()))
    property.property_usage_type = 'Residential';
  return property;
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures;
  const roll = captures.find((c) => c.name === 'roll');
  const request = roll?.request;
  const date = request?.url?.match(/^https:\/\/epc-assets\.elpasoco\.com\/wp-content\/uploads\/sites\/4\/Data\/EPC-Parcel-Data-(\d{8})\.zip$/)?.[1];
  if (captures.length !== 1 || request?.method !== 'GET' || !date ||
      roll.provenance?.member !== 'EPC Parcel Data.txt' || roll.provenance.source_id !== 'epc_roll')
    return reject('INVALID_ROLL_SOURCE');
  const row = parseJson(await readCapture('roll'));
  const id = row?.PARCEL;
  const fields = ['LastUpdate', 'LOCATION', 'PARTIALLEGAL', 'ZONING', 'LANDCODEDESCR', 'Acreage',
    'IMPCOUNT', 'IMPLOCALDESCR', 'YearBlt', 'UNITS', 'RESSTYLE', 'TotalBSMT', 'FinishedBSMT',
    'MARKETVALUE', 'ASSESSEDVALUE_NONSCHOOL'];
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || input.parcel?.parcel_identifier !== id ||
      input.captures.request_identifier !== id || !fields.every((k) => typeof row[k] === 'string'))
    return reject('INVALID_ROLL_ROW');
  const stamp = row.LastUpdate.match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/);
  if (!stamp || stamp[3] + stamp[1].padStart(2, '0') + stamp[2].padStart(2, '0') !== date)
    return reject('INCONSISTENT_ROLL_DATE');
  const site = situs(row.LOCATION);
  if (site.reason) return reject(site.reason);
  const property = parcelProperty(row);
  const market = row.MARKETVALUE.trim();
  const assessment = row.ASSESSEDVALUE_NONSCHOOL.trim();
  if (![market, assessment].every((v) => /^\d+$/.test(v) && Number.isSafeInteger(Number(v))))
    return reject('INVALID_ASSESSMENT_AMOUNT');
  // The publication date is not the levy year. No district breakdown,
  // millage, land or improvement components are present in this file.
  const tax = {
    tax_year: null,
    millage_rate: null,
    property_market_value_amount: Number(market),
    property_land_amount: null,
    property_building_amount: null,
    property_assessed_value_amount: Number(assessment),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  await writeJson('source_http_request', request);
  await writeJson('property', property);
  await writeJson('tax', tax);
  await writeRelationship({
    type: 'property_has_tax',
    name: 'rel_tax',
    from: 'property',
    to: 'tax',
  });
  for (const from of ['tax', 'property']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request',
    });
  }
  await writeJson('normalized_address', site);
  await writeJson('location', location(property.property_legal_description_text));
  for (const [key, to] of [
    ['address', 'normalized_address'],
    ['location', 'location'],
  ]) {
    await writeRelationship({
      type: 'property_has_' + key,
      name: 'rel_' + key,
      from: 'property',
      to,
    });
    await writeRelationship({
      type: to + '_has_source_http_request',
      name: 'rel_source_' + key,
      from: to,
      to: 'source_http_request',
    });
  }
  await writeJson('file', { name: 'El Paso County EPC parcel roll', original_url: request.url });
  await writeRelationship({
    type: 'file_has_source_http_request',
    name: 'rel_file_source',
    from: 'file',
    to: 'source_http_request',
  });
  await writeRelationship({
    type: 'property_has_file',
    name: 'rel_property_file',
    from: 'property',
    to: 'file',
  });
  await writeRelationship({ type: 'tax_has_file', name: 'rel_tax_file', from: 'tax', to: 'file' });
}
