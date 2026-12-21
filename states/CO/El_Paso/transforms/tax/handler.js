function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function situs(card) {
  // The assessor's "adr" field can be a mailing address. Use the situs header only.
  const header = card.parcel.header.header_address;
  if (header != null && typeof header !== 'string' && !Array.isArray(header))
    return { reason: 'INVALID_SITUS_ADDRESS' };
  const addresses = Array.isArray(header)
    ? header
    : header?.trim().startsWith('[')
      ? parseJson(header)
      : [header || ''];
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
  const details = card.parcel.sections[0][0];
  if (!Array.isArray(details) || details.length !== 1 || details[0]?.id !== card.id || card.active !== true)
    return { reason: 'AMBIGUOUS_SCHEDULE' };
  const clean = (v) => v.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!Array.isArray(addresses) || addresses.length !== 1 || typeof addresses[0] !== 'string')
    return { reason: 'INVALID_SITUS_ADDRESS' };
  let street = clean(addresses[0]);
  const listed = details[0].address_list;
  if (listed != null) {
    const sites = Array.isArray(listed) ? listed : parseJson(listed);
    if (!Array.isArray(sites) || sites.length !== 1 || typeof sites[0] !== 'string' || clean(sites[0]) !== street)
      return { reason: 'CONFLICTING_SITUS_ADDRESS' };
  }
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

function location(card, legal) {
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)\b/i)?.[1] ?? null,
    block: legal?.match(/\bBL(?:OC)?K\s+([\w-]+)\b/i)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
  };
  // Use the assessor center only when both coordinates agree with the parcel
  // extent. An extent midpoint need not lie within a parcel.
  const points = Array.from((card.parcel.bounds || '').matchAll(/(-\d+\.\d+)\s+(\d+\.\d+)/g));
  if (points.length) {
    const extent = (i) => {
      const values = points.map((p) => Number(p[i]));
      return [Math.min(...values), Math.max(...values)];
    };
    const [west, east] = extent(1);
    const [south, north] = extent(2);
    const x = Number(card.ctx);
    const y = Number(card.cty);
    const inside = x >= west && x <= east && y >= south && y <= north;
    if (inside) {
      location.longitude = x;
      location.latitude = y;
    }
  }
  return location;
}

function parcelProperty(card) {
  const {
    id,
    parcel: { sections },
  } = card;
  const details = sections[0][0][0];
  const legal = details.legalText?.trim() || null;
  const property = {
    parcel_identifier: id,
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
  if (details.zone?.trim()) property.zoning = details.zone.trim();
  const buildings = sections[2]?.[0] ?? [];
  if (!Array.isArray(buildings) || buildings.some((b) => b.id != null && b.id !== id)) return { reason: 'BUILDING_SCHEDULE_MISMATCH' };
  if (buildings.length === 1) {
    const { YearBlt, UnitCount, ResStyle } = buildings[0];
    if (Number.isInteger(YearBlt) && YearBlt >= 1000) {
      property.property_structure_built_year = YearBlt;
      property.build_status = 'Improved';
    }
    if (Number.isInteger(UnitCount) && UnitCount > 0) property.number_of_units = UnitCount;
    if (ResStyle === 'MODULAR') property.structure_form = 'Modular';
  }
  const uses = sections[1]?.[0] ?? [];
  if (!Array.isArray(uses) || uses.some((u) => u.id != null && u.id !== id)) return { reason: 'LAND_SCHEDULE_MISMATCH' };
  if (
    uses.length &&
    uses.every((u) =>
      /^(SINGLE FAMILY RESIDENTIAL|VACANT RESIDENTIAL LOTS)$/.test(u.CountyUseDescription),
    )
  )
    property.property_usage_type = 'Residential';
  return property;
}

function category(name) {
  if (/^EL PASO COUNTY$/i.test(name)) return 'County';
  if (/^CITY OF /i.test(name)) return 'Municipal';
  if (/\bSCHOOL DISTRICT\b/i.test(name)) return 'School District';
  if (/\bLIBRARY DISTRICT\b/i.test(name)) return 'Library District';
  if (/\bWATER (?:CONSERVANCY )?DISTRICT\b/i.test(name)) return 'Water District';
  if (/\b(?:IMPROVEMENT DISTRICT|SIMD)\b/i.test(name)) return 'Improvement District';
  if (/\bDISTRICT\b/i.test(name)) return 'Special District';
  return null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures;
  const request = captures.find((c) => c.name === 'card')?.request;
  if (captures.length !== 1 || request?.method !== 'GET')
    throw Error('Expected assessor card request');
  const card = parseJson(await readCapture('card'));
  const id = card?.id;
  if (
    typeof id !== 'string' || !/^\d{10}$/.test(id) ||
    card.parcel?.header?.par !== id || !Array.isArray(card.parcel.sections?.[0]) ||
    request.url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + id ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    return reject('INVALID_ASSESSOR_CARD');
  if (card.active !== true) return reject('INACTIVE_PARCEL');
  const site = situs(card);
  if (site.reason) return reject(site.reason);
  const property = parcelProperty(card);
  if (property.reason) return reject(property.reason);
  const sections = card.parcel.sections;
  const values = sections[0][1]?.[0];
  const levies = sections[4]?.[0];
  const first = levies?.[0];
  if (
    !Array.isArray(sections[0][1]) || sections[0][1].length !== 1 ||
    values?.id !== id || !Array.isArray(levies) ||
    !Number.isInteger(first?.entityyear) ||
    first.entityyear < 1000 ||
    first.entityyear > 9999 ||
    !levies.every(
      (l) => l?.par === id && l.entityyear === first.entityyear && l.parcellevy === first.parcellevy,
    )
  ) {
    return reject('INVALID_LEVY_DATA');
  }
  function amount(value) {
    const text = String(value).trim();
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
      return null;
    return Number(text.replace(/[$,]/g, ''));
  }
  // School and other jurisdictions use different assessment bases. No bill is inferred.
  const tax = {
    tax_year: first.entityyear,
    millage_rate: amount(first.parcellevy),
    property_market_value_amount: amount(values.TotMkt),
    property_land_amount: amount(values.landmarket),
    property_building_amount: amount(values.impmarket),
    property_assessed_value_amount: amount(values.TotAssd_NonSchool),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (![tax.millage_rate, tax.property_market_value_amount, tax.property_land_amount,
        tax.property_building_amount, tax.property_assessed_value_amount].every(Number.isFinite))
    return reject('INVALID_ASSESSMENT_AMOUNT');
  // Road and bridge shares are levy components, not separate taxing bodies.
  const authorities = levies
    .filter((row) => row.name?.trim() && !/ROAD & BRIDGE/i.test(row.name))
    .map((row) => ({
      authority_account_identifier: String(row.id ?? '').trim() || null,
      authority_name: row.name.trim(),
      authority_category: category(row.name.trim()),
    }));
  // Assessed totals do not establish each district's taxable amount after exemptions.
  await writeJson('source_http_request', request);
  await writeJson('property', property);
  await writeJson('tax', tax);
  // The group allows one direct authority link. Preserve each district's own source link.
  for (const [index, authority] of authorities.entries()) {
    const name = 'tax_authority_' + (index + 1);
    await writeJson(name, authority);
    await writeRelationship({
      type: 'tax_authority_has_source_http_request',
      name: 'rel_source_' + name,
      from: name,
      to: 'source_http_request',
    });
    if (authority.authority_category === 'County') {
      await writeRelationship({
        type: 'tax_has_authority',
        name: 'rel_tax_authority',
        from: 'tax',
        to: name,
      });
      await writeRelationship({
        type: 'property_has_tax_authority',
        name: 'rel_property_authority',
        from: 'property',
        to: name,
      });
    }
  }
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
  await writeJson('location', location(card, property.property_legal_description_text));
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
  await writeJson('file', { name: 'El Paso County assessor record', original_url: request.url });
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
