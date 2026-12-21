// Louisville Metro Urban Parcels (2024 planning snapshot). The four layers
// overlap. Project the complete transfer series and parcel details without
// collecting current owners or their mailing addresses.
const url =
  'https://services1.arcgis.com/79kfd2K6fskCAkyg/arcgis/rest/services/Urban_Parcels/FeatureServer/query';
const columns =
  'PARCELID,PARCELID_1,BLOCK,LOT,SUBLOT,BLOCKLOT,BLOCK_1,LOT_1,SUBLOT_1,BLOCKLOT_1,LRSN,LRSN_1,PROP_ADDRE,PROP_HOUSE,PROP_DIR,PROP_STREE,PROP_STR_1,UNIT,SUBDIVISIO,UNIT_COUNT,ZONING_COD,DEED_BOOK1,DEED_PAGE1,TRANSFER_D,CONSIDERAT,TRANSFER_T,STATE_VALI,PVA_VALID1,DEED_BOOK2,DEED_PAGE2,TRANSFER_1,CONSIDER_1,TRANSFER_2,STATE_VA_1,PVA_VALID2,DEED_BOOK3,DEED_PAGE3,TRANSFER_3,CONSIDER_2,TRANSFER_4,STATE_VA_2,PVA_VALID3,REM_DEEDBO,REM_DEEDPA,REM_DEEDDA';
const valid = (id) =>
  typeof id === 'string' && /^(?!0{12}$)\d{3}[A-Z0-9]{9}$/.test(id);
function request(where, outFields) {
  const defs = [0, 1, 2, 3].map((layerId) => ({ layerId, where, outFields }));
  const body =
    'f=json&returnGeometry=false&layerDefs=' +
    encodeURIComponent(JSON.stringify(defs)).replace(/'/g, '%27');
  return {
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  };
}
const primary = (id) => request("PARCELID='" + id + "'", columns);
function rows(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.layers) ||
    data.layers.length !== 4 ||
    data.layers
      .map((x) => x.id)
      .sort()
      .join() !== '0,1,2,3' ||
    data.layers.some(
      (x) => x.error || x.exceededTransferLimit || !Array.isArray(x.features),
    )
  )
    throw invalidSourceRecord;
  return data.layers.flatMap((x) => x.features.map((f) => f.attributes));
}
const parts = [
  ['TRANSFER_D', 'CONSIDERAT'],
  ['TRANSFER_1', 'CONSIDER_1'],
  ['TRANSFER_3', 'CONSIDER_2'],
];
function select(data, id) {
  const all = rows(data),
    a = all[0];
  if (
    !a ||
    !valid(id) ||
    a.PARCELID !== id ||
    a.PARCELID_1 !== id ||
    !a.LRSN ||
    a.LRSN !== a.LRSN_1 ||
    a.BLOCK + a.LOT + a.SUBLOT !== id ||
    a.BLOCKLOT !== a.BLOCK + a.LOT ||
    ['BLOCK', 'LOT', 'SUBLOT', 'BLOCKLOT'].some((k) => a[k] !== a[k + '_1']) ||
    all.some((r) =>
      columns.split(',').some((k) => !Object.hasOwn(r, k) || r[k] !== a[k]),
    )
  )
    throw invalidSourceRecord;
  if (
    !a.PROP_ADDRE?.trim() ||
    a.REM_DEEDDA !== a.TRANSFER_D ||
    a.REM_DEEDBO !== a.DEED_BOOK1 ||
    a.REM_DEEDPA !== a.DEED_PAGE1
  )
    throw Error('Conflicting parcel address or latest deed');
  const sales = [];
  for (const [i, [dateKey, priceKey]] of parts.entries()) {
    const date = a[dateKey],
      price = a[priceKey],
      n = i + 1,
      book = a['DEED_BOOK' + n].trim(),
      page = a['DEED_PAGE' + n].trim();
    if (
      (date === -2208988800000 || date === -2209161600000 || date === null) &&
      !book &&
      !page &&
      !price
    )
      continue;
    if (
      !Number.isSafeInteger(date) ||
      date <= Date.UTC(1900, 0, 1) ||
      date >= Date.UTC(2025, 0, 1) ||
      date % 86400000 ||
      (price !== null && (!Number.isFinite(price) || price < 0)) ||
      !(/^[A-Z0-9]+$/.test(book) && /^[A-Z0-9]+$/.test(page)) ||
      sales.some((s) => s.date < date || (s.book === book && s.page === page))
    )
      throw invalidSourceRecord;
    sales.push({ date, price, book, page });
  }
  if (!sales.length) throw noPublishedTransfer;
  return { a, sales };
}
// Match book/page across every transfer position, including other layers.
// Do not assign a shared deed's price to each parcel.
function references(sales) {
  const where = sales
    .flatMap((s) =>
      [1, 2, 3].map(
        (n) =>
          '(DEED_BOOK' +
          n +
          "='" +
          s.book +
          "' AND DEED_PAGE" +
          n +
          "='" +
          s.page +
          "')",
      ),
    )
    .join(' OR ');
  return request(
    where,
    'PARCELID,DEED_BOOK1,DEED_PAGE1,DEED_BOOK2,DEED_PAGE2,DEED_BOOK3,DEED_PAGE3',
  );
}
function check(data, id, sales) {
  const matches = rows(data);
  const has = (a, s) =>
    [1, 2, 3].some(
      (n) =>
        a['DEED_BOOK' + n]?.trim() === s.book &&
        a['DEED_PAGE' + n]?.trim() === s.page,
    );
  if (matches.some((a) => !valid(a.PARCELID) || !sales.some((s) => has(a, s))))
    throw invalidSourceRecord;
  return sales.map((s) => {
    const parcels = new Set(
      matches.filter((a) => has(a, s)).map((a) => a.PARCELID),
    );
    if (!parcels.has(id)) throw invalidSourceRecord;
    return parcels.size === 1;
  });
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Plz Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    PKY: 'Pkwy',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'KY') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  async function property(fields, site, location, name, original_url) {
    await writeJson(req, capture.request);
    const doc = input.capture_documents?.[capture.name];
    if (!doc) throw Error('Missing embedded record');
    await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', site),
    );
    if (location)
      await link(
        'property_has_location',
        'property',
        await entity('location', location),
      );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures;
  const c = captures.find((x) => x.name === 'parcel'),
    d = captures.find((x) => x.name === 'deeds');
  function verify(capture, expected) {
    const r = capture?.request;
    if (
      !r ||
      r.url !== url ||
      r.method !== 'POST' ||
      r.body !== expected.body ||
      r.json != null ||
      Object.keys(r.multiValueQueryString || {}).length ||
      Object.keys(r.headers).length !== 1 ||
      r.headers['content-type'] !== expected.headers['content-type']
    )
      throw Error('Unexpected planning query');
  }
  const id = /PARCELID='([A-Z0-9]+)'/.exec(
    decodeURIComponent(c?.request?.body),
  )?.[1];
  if (!valid(id) || captures.length !== 2)
    throw invalidSourceRecord;
  verify(c, primary(id));
  const { a, sales } = select(JSON.parse(await ctx.readCapture(c.name)), id);
  verify(d, references(sales));
  const unique = check(JSON.parse(await ctx.readCapture(d.name)), id, sales);
  const [number, pre, name, type, unit] = [
    a.PROP_HOUSE,
    a.PROP_DIR,
    a.PROP_STREE,
    a.PROP_STR_1,
    a.UNIT,
  ].map(clean);
  if (
    ![a.PROP_HOUSE, a.PROP_DIR, a.PROP_STREE, a.PROP_STR_1, a.UNIT].every(
      (x) => typeof x === 'string',
    ) ||
    clean(a.PROP_ADDRE) !==
      [number, pre, name, type, unit].filter(Boolean).join(' ')
  )
    throw invalidSourceRecord;
  const site = {
    ...address(number, pre, name, type, '', unit, '', ''),
    county_name: 'Jefferson',
  };
  const fields = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (clean(a.SUBDIVISIO) && !invalid.test(clean(a.SUBDIVISIO)))
    fields.subdivision = a.SUBDIVISIO.trim();
  if (clean(a.ZONING_COD) && !invalid.test(clean(a.ZONING_COD)))
    fields.zoning = a.ZONING_COD.trim();
  if (Number.isSafeInteger(a.UNIT_COUNT) && a.UNIT_COUNT > 0)
    fields.number_of_units = a.UNIT_COUNT;
  const { property, entity, link } = writer(ctx, c);
  const refs = sales.map((s) => s.book + '/' + s.page).join(', ');
  // A GET replay of the full POST exceeds ArcGIS query-string limits.
  // Provide a smaller, parcel-specific view for the file link.
  const view = request(
    "PARCELID='" + id + "'",
    'PARCELID,PROP_ADDRE,UNIT,DEED_BOOK1,DEED_PAGE1,TRANSFER_D,CONSIDERAT,DEED_BOOK2,DEED_PAGE2,TRANSFER_1,CONSIDER_1,DEED_BOOK3,DEED_PAGE3,TRANSFER_3,CONSIDER_2',
  );
  await property(
    fields,
    site,
    { block: a.BLOCK, lot: a.LOT, township: null, range: null, section: null },
    'Louisville Urban Parcels 2024, deed book/page ' + refs,
    url + '?' + view.body,
  );
  await ctx.writeJson('source_http_request_deeds', d.request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request_deeds',
    ctx.input.capture_documents.deeds,
  );
  for (const [i, s] of sales.entries()) {
    const item = {
      ownership_transfer_date: new Date(s.date).toISOString().slice(0, 10),
    };
    if (unique[i] && s.price > 0) item.purchase_price_amount = s.price;
    const key = await entity('sales_history', item, '_' + (i + 1));
    await link(
      'sales_history_has_source_http_request',
      key,
      'source_http_request_deeds',
    );
    // The group has singular property and file edges. Earlier transfers
    // remain individually linked to both captured requests.
    if (i === 0) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
