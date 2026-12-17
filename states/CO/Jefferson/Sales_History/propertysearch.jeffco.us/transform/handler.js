const assessor = 'https://propertysearch.jeffco.us/api/';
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
      (unitAt < 0 || /^[A-Z\d-]+$/.test(unit)) &&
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
  const lookup = await read('index', assessor + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.totalCount === 1 &&
      lookup.items.length === 1 &&
      row.ain === id &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing assessor match',
  );
  const { pin, uniquePropertyId: key } = row;
  async function api(name, path, root = assessor) {
    const data = await read(name, root + path);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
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
    check(Array.isArray(rows) && rows.every((x) => x.pin === pin), 'Detail PIN mismatch for ' + name);
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  result.sales = await list('transfers', 'transfer');
  return result;
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = (name) => input.captures.captures.find((c) => c.name === name);
  const id = capture('index')?.request.multiValueQueryString?.ain?.[0];
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Wrong requested parcel',
  );
  const data = await collect(id, async (name, url) => {
    const req = capture(name)?.request;
    check(req?.url === url && req.method === 'GET', 'Unexpected source for ' + name);
    return JSON.parse(await readCapture(name));
  });
  const { address, card, legal } = data;
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const source = (k) => 'source_http_request_' + k.replace(/-/g, '_').toLowerCase();
  for (const { name, request } of input.captures.captures) {
    await writeJson(source(name), request);
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name]);
  }
  async function emit(type, name, value, ...sources) {
    await writeJson(name, value);
    for (const k of new Set(sources)) await link(type + '_has_source_http_request', name, source(k));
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
  const seen = new Set();
  for (const [i, r] of sales.entries()) {
    const date = r.docDate?.split('T')[0];
    check(/^\d{4}-\d\d-\d\d$/.test(date) && !seen.has(r.docNumber), 'Invalid or duplicate transfer');
    seen.add(r.docNumber);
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
