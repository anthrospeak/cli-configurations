const service = 'https://propertysearch.jeffco.us/api/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(street, cityZip, county = 'Jefferson') {
  const locality = /^([A-Z .'-]+),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
    clean(cityZip).toUpperCase(),
  );
  const tokens = clean(street).toUpperCase().replace(/\./g, '').split(' ');
  const number = tokens.shift();
  check(locality && /^\d+[A-Z]?$/.test(number) && +number !== 0, 'Invalid property address');
  const missing =
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|UNDETERMINED|VACANT|UNINCORPORATED|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A)\b/;
  check(
    !/^0+[A-Z]?$/.test(number) &&
      !missing.test(tokens.join(' ')) &&
      !missing.test(locality[1]) &&
      !/^(00000|99999)$/.test(locality[3]) &&
      (!county || locality[2] === 'CO'),
    'Missing or placeholder situs',
  );
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => /^(?:UNIT|APT|STE|SUITE|#.*)$/.test(t));
  const unit =
    unitAt < 0
      ? null
      : tokens
          .splice(unitAt)
          .join(' ')
          .replace(/^(?:(?:UNIT|APT|STE|SUITE) )?#?\s*/, '');
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'St Dr Ave Pl Blvd Pkwy Rd Cir Sq Ct Way Trl Ln Ter Hwy Loop Run Aly Pt Path Pass Pike Vw Cv Rdg Xing Grv Bnd Hts Gln Park'.split(
      ' ',
    );
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      tokens.every((t) => /^[A-Z0-9'-]+$/.test(t)) &&
      /[A-Z]/.test(tokens.join(' ')) &&
      (unitAt < 0 || (/^[A-Z\d-]+$/.test(unit) && !missing.test(unit))) &&
      !tokens.some((t) => dir.test(t)) &&
      !tokens.slice(0, -1).some((t) => suffixes.some((s) => s.toUpperCase() === t)),
    'Ambiguous street or unit',
  );
  return {
    country_code: 'US',
    state_code: locality[2],
    county_name: county,
    city_name: locality[1],
    postal_code: locality[3],
    plus_four_postal_code: locality[4] || null,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

// The seed's GIS PIN is called AIN by the assessor. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', service + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.success === true &&
      lookup.responseStatus === 200 &&
      lookup.uri === 'api/ain?ain=' + id &&
      lookup.totalCount === 1 &&
      lookup.filteredCount === 1 &&
      lookup.items.length === 1 &&
      row?.ain === id &&
      typeof row.pin === 'string' &&
      typeof row.uniquePropertyId === 'string' &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing parcel match',
  );
  const { pin, uniquePropertyId: key } = row;
  function verifyKeys(obj) {
    if (!obj || typeof obj !== 'object') return;
    check(
      (obj.uniquePropertyId == null || obj.uniquePropertyId === key) &&
        (obj.pin == null || obj.pin === pin) &&
        (obj.ain == null || obj.ain === id),
      'Conflicting parcel identifier',
    );
    for (const child of Object.values(obj)) verifyKeys(child);
  }
  async function api(name, path) {
    const data = await read(name, service + path);
    verifyKeys(data);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        typeof p.propertyAddress === 'string' &&
        typeof row.city === 'string' &&
        clean(row.city) &&
        typeof row.postalCode === 'string' &&
        /^\d{5}(-\d{4})?$/.test(row.postalCode) &&
        (p.city == null || clean(p.city) === clean(row.city)) &&
        (p.postalCode == null || p.postalCode === row.postalCode) &&
        p.addressNumber === parseInt(clean(p.propertyAddress), 10) &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const card = verify((await api('card', 'property/' + key)).propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  async function list(name, type = name, param = key) {
    const rows = (await api(name, type + '/' + param))[type + 'DetailsList'];
    check(
      Array.isArray(rows) && rows.every((x) => x.pin === pin),
      'Detail PIN mismatch for ' + name,
    );
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  result.sales = await list('transfers', 'transfer');
  const documents = new Set();
  for (const sale of result.sales) {
    check(
      typeof sale.docNumber === 'string' &&
        clean(sale.docNumber) &&
        !documents.has(sale.docNumber) &&
        /^\d{4}-\d{2}-\d{2}T/.test(sale.docDate) &&
        Number.isFinite(Date.parse(sale.docDate)) &&
        new Date(sale.docDate.slice(0, 10)).toISOString().slice(0, 10) ===
          sale.docDate.slice(0, 10) &&
        (sale.consideration == null ||
          (Number.isFinite(sale.consideration) && sale.consideration >= 0)),
      'Invalid or duplicate transfer',
    );
    documents.add(sale.docNumber);
  }
  return result;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const capture = (name) => captures.find((c) => c.name === name);
  const id = capture('index')?.request.multiValueQueryString?.ain?.[0];
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Requested parcel conflicts with capture',
  );
  const used = new Set();
  const data = await collect(id, async (name, url, query) => {
    const req = capture(name)?.request;
    check(
      !used.has(name) &&
        req?.url === url &&
        req.method === 'GET' &&
        JSON.stringify(req.multiValueQueryString || {}) === JSON.stringify(query || {}),
      'Unexpected source for ' + name,
    );
    used.add(name);
    return JSON.parse(await readCapture(name));
  });
  check(used.size === captures.length, 'Unexpected extra capture');
  const { address, card, legal } = data;
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const source = (k) => 'source_http_request_' + k.replace(/-/g, '_').toLowerCase();
  for (const { name, request } of input.captures.captures) {
    await writeJson(source(name), request);
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    );
  }
  async function emit(type, name, value, ...sources) {
    await writeJson(name, value);
    for (const k of new Set(sources))
      await link(type + '_has_source_http_request', name, source(k));
    return name;
  }
  await emit('normalized_address', 'normalized_address', address, 'index', 'card');
  const subdivision = clean(card.subdivision).replace(/^\d+\s+/, '') || undefined;
  const description = legal
    .map((r) =>
      [
        ['Lot', r.lot],
        ['Block', r.block],
        ['Tract', r.tract],
        ['Section', r.section],
        ['Township', r.township],
        ['Range', r.range],
        ['Quarter', r.quarterSection],
      ]
        .filter(([, v]) => clean(v))
        .map((pair) => pair.join(' '))
        .join(', '),
    )
    .filter(Boolean)
    .join(' / ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: [subdivision, description].filter(Boolean).join(', ') || null,
    subdivision,
  };
  if (/\bResidential\b/i.test(card.propertyClassDescription))
    property.property_usage_type = 'Residential';
  const propertySources = ['card', 'legal'];
  await emit('property', 'property', property, ...propertySources);
  await link('property_has_address', 'property', 'normalized_address');
  const location = {};
  for (const k of ['township', 'range', 'section', 'block', 'lot']) {
    const v = clean(legal[0][k]);
    location[k] = v && legal.every((r) => clean(r[k]) === v) ? v : null;
  }
  if (card.latitude > 39 && card.latitude < 41 && card.longitude < -104 && card.longitude > -107)
    Object.assign(location, { latitude: card.latitude, longitude: card.longitude });
  await emit('location', 'location', location, 'legal', 'card');
  await link('property_has_location', 'property', 'location');
  async function file(k, label) {
    const name = await emit(
      'file',
      'file_' + k,
      { name: label, original_url: capture(k).request.url },
      k,
    );
    await link('property_has_file', 'property', name);
    return name;
  }
  // The assessor table includes certificates and other administrative documents.
  // A deed with zero consideration is still a transfer, not a sale for $0.
  const sales = data.sales.filter(
    (r) =>
      (/\bdeed\b/i.test(r.deedTypeDescription) &&
        !/trust deed|deed of trust|release|correction/i.test(r.deedTypeDescription)) ||
      (r.deedTypeDescription === 'Other' && r.consideration > 0),
  );
  sales.sort((a, b) => b.docDate.localeCompare(a.docDate));
  for (const [i, r] of sales.entries()) {
    const date = r.docDate?.split('T')[0];
    const sale = { ownership_transfer_date: date };
    if (r.consideration > 0) sale.purchase_price_amount = r.consideration;
    const name = await emit('sales_history', 'sales_history_' + i, sale, 'transfers');
    if (i === 0) await link('property_has_sales_history', 'property', name);
  }
  // Sales History permits only one direct transfer and file link.
  check(sales.length, 'No qualifying transfers');
  const table = await file('transfers', 'Jefferson County transfer history');
  await link('sales_history_has_file', 'sales_history_0', table);
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["buildings","extras","levies","levy#","rolls","structuralarea#","structuralunit#","subarea#","value#","values"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
