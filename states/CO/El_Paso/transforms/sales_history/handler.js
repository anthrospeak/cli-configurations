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

function sales(table, id) {
  if (!Array.isArray(table?.headers) || !Array.isArray(table.body))
    return { reason: 'INVALID_SALES_TABLE' };
  const columns = ['Sale Date', 'Sale Price', 'Sale Type', 'Reception'].map((key) =>
    table.headers.indexOf(key) === table.headers.lastIndexOf(key) ? table.headers.indexOf(key) : -1,
  );
  if (columns.some((i) => i < 0)) return { reason: 'INVALID_SALES_COLUMNS' };
  const rows = [];
  for (const item of table.body) {
    if (!Array.isArray(item?.row) || !Array.isArray(item.subdata))
      return { reason: 'INVALID_SALES_ROW' };
    const schedules = item.subdata.filter((c) => c?.title === 'Schedule No');
    if (schedules.length !== 1 || schedules[0].value !== id)
      return { reason: 'SALE_PARCEL_MISMATCH' };
    const [date, amount, type, reception] = columns.map((i) => item.row[i]);
    const details = item.subdata.filter((c) => c?.title === 'Reception');
    if (details.some((c) => /^\d+$/.test(String(c.value)) && String(c.value) !== String(reception)))
      return { reason: 'CONFLICTING_RECEPTION' };
    const parts = typeof date === 'string' && date.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
    if (!parts) return { reason: 'INVALID_SALE_DATE' };
    const iso = parts[3] + '-' + parts[1] + '-' + parts[2];
    const time = new Date(iso + 'T00:00:00Z');
    if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 10) !== iso)
      return { reason: 'INVALID_SALE_DATE' };
    const key = /^\d+$/.test(String(reception))
      ? String(reception)
      : 'date-' + parts[3] + parts[1] + parts[2];
    rows.push({ date: iso, amount, type, key });
  }
  return { rows: rows.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key)) };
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

export async function handler({ input, readCapture, writeJson, writeRelationship, reject, skip }) {
  const captures = input.captures.captures;
  const request = captures.find((c) => c.name === 'card')?.request;
  if (captures.length !== 2 || request?.method !== 'GET')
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
  const capture = captures.find((c) => c.name === 'sales');
  if (capture?.request?.method !== 'GET') throw Error('Expected sales request');
  if (capture.request.url !== 'https://api.spatialest.com/v1/co/elpaso/sales-history/' + id)
    return reject('SALES_REQUEST_MISMATCH');
  const history = parseJson(await readCapture('sales'));
  if (!history || history.error || history.payload?.error) return reject('INVALID_SALES_TABLE');
  const { rows, reason } = sales(history.payload?.table, id);
  if (reason) return reject(reason);
  if (!rows.length) return skip('NO_QUALIFYING_SALE');
  const [sale] = rows;
  if (rows.filter((row) => row.key === sale.key).length !== 1)
    return reject('AMBIGUOUS_LATEST_SALE');
  const transfers = [];
  const seen = new Map();
  for (const row of rows) {
    // Dates without a reception number can legitimately recur. Only a
    // requested date must select one unique row.
    if (!row.key.startsWith('date-') && seen.has(row.key)) {
      if (JSON.stringify(seen.get(row.key)) !== JSON.stringify(row))
        return reject('CONFLICTING_SALE_RECORDS');
      continue;
    }
    seen.set(row.key, row);
    transfers.push(row);
  }
  await writeJson('source_http_request_sales', capture.request);
  await writeJson('source_http_request', request);
  await writeJson('property', property);
  // Only the latest unique transfer can be selected by this parcel-only workflow.
  // Only it can have a property and file link. All rows share the table request.
  let index = 0;
  for (const row of transfers) {
    const entity = { ownership_transfer_date: row.date };
    const price = String(row.amount).trim();
    // A multi-parcel price is not the consideration for this parcel alone.
    if (/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(\.\d+)?$/.test(price) && !/multiple prop/i.test(row.type))
      entity.purchase_price_amount = Number(price.replace(/[$,]/g, ''));
    if (row.type === 'Arms-Length Sale') entity.sale_type = 'TypicallyMotivated';
    if (row.type === 'REO or Sale After Foreclosure') entity.sale_type = 'ReoPostForeclosureSale';
    const name = row === sale ? 'sales_history' : 'sales_history_' + ++index;
    await writeJson(name, entity);
    await writeRelationship({
      type: 'sales_history_has_source_http_request',
      name: 'rel_source_' + name,
      from: name,
      to: 'source_http_request_sales',
    });
  }
  await writeJson('file', {
    name: 'El Paso County sale ' + sale.key,
    original_url: capture.request.url,
  });
  await writeRelationship({
    type: 'property_has_sales_history',
    name: 'rel_sale',
    from: 'property',
    to: 'sales_history',
  });
  await writeRelationship({
    type: 'property_has_source_http_request',
    name: 'rel_property_source',
    from: 'property',
    to: 'source_http_request',
  });
  for (const from of ['sales_history', 'property']) {
    await writeRelationship({
      type: from + '_has_file',
      name: 'rel_file_' + from,
      from,
      to: 'file',
    });
  }
  await writeRelationship({
    type: 'file_has_source_http_request',
    name: 'rel_source_file',
    from: 'file',
    to: 'source_http_request_sales',
  });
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
}
