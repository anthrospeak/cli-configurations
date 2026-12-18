function situs(card) {
  // The assessor's "adr" field can be a mailing address. Use the situs header only.
  const header = card.parcel.header.header_address;
  const addresses = Array.isArray(header)
    ? header
    : header?.trim().startsWith('[')
      ? JSON.parse(header)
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
  if (details.length !== 1 || details[0].id !== card.id || card.active !== true)
    throw Error('Ambiguous assessor schedule');
  const clean = (v) => v.trim().toUpperCase().replace(/\s+/g, ' ');
  if (addresses.length !== 1 || typeof addresses[0] !== 'string')
    throw Error('Expected one assessor situs');
  let street = clean(addresses[0]);
  const listed = details[0].address_list;
  if (listed != null) {
    const sites = Array.isArray(listed) ? listed : JSON.parse(listed);
    if (sites.length !== 1 || clean(sites[0]) !== street) throw Error('Conflicting assessor situs');
  }
  const unit = street.match(/ (?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/);
  if (unit) {
    address.unit_identifier = unit[1];
    street = street.slice(0, unit.index);
  }
  if (/[#,;/]|\b(?:UNIT|APT|STE|SUITE|BLDG|UNKNOWN|UNASSIGNED|TBD)\b/.test(street))
    throw Error('Ambiguous street or unit');
  const parts = street.split(' ');
  if (!/^[1-9]\d*[A-Z]?$/.test(parts[0])) throw Error('Missing situs number');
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
    throw Error('Missing or ambiguous situs street');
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
  if (details.id !== id) throw Error('Assessor section mismatch');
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
  if (buildings.some((b) => b.id != null && b.id !== id)) throw Error('Building schedule mismatch');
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
  if (uses.some((u) => u.id != null && u.id !== id)) throw Error('Land schedule mismatch');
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

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const card = JSON.parse(await readCapture('card'));
  const request = input.captures.captures.find((c) => c.name === 'card').request;
  const id = card.id;
  if (
    input.captures.captures.filter((c) => c.name === 'card').length !== 1 ||
    !card.active ||
    !/^\d{10}$/.test(id) ||
    card.parcel.header.par !== id ||
    request.url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + id ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Parcel mismatch');
  const sections = card.parcel.sections;
  const site = situs(card);
  const property = parcelProperty(card);
  const values = sections[0][1][0];
  const levies = sections[4]?.[0];
  const first = levies?.[0];
  if (
    sections[0][1].length !== 1 ||
    values.id !== id ||
    !Number.isInteger(first?.entityyear) ||
    first.entityyear < 1000 ||
    first.entityyear > 9999 ||
    !levies.every(
      (l) => l.par === id && l.entityyear === first.entityyear && l.parcellevy === first.parcellevy,
    )
  ) {
    throw Error('Missing or inconsistent levy data');
  }
  function amount(value) {
    const text = String(value).trim();
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
      throw Error('Unexpected assessor number');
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
