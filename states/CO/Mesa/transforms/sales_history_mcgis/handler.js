const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (id) => typeof id === 'string' && /^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(id);
function address(raw) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'/\-]+?)(?: #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CO (8\d{4})(?:-(\d{4}))?$/.exec(
      raw,
    );
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    /^(?:[-0]+)$/.test(m[3]) ||
    /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|UNASSIGNED|UNADDRESSED|NONE|NO SITE|NO SITUS|NO STREET|ADDRESS|VACANT|MULTIPLE|VARIOUS|TBD|TBA|PENDING|REDACTED|WITHHELD|CONFIDENTIAL|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNAVAILABLE|NULL|N A|NA|N\/A|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|X{2,})\b/.test(
      raw.replaceAll('.', ''),
    )
  )
    throw invalidSourceRecord;
  const words = m[2].split(' '),
    direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffix =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Aly'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null;
  if (
    !words.length ||
    words.some((w) => direction.test(w) || !/^([A-Z0-9][A-Z0-9'.-]*|\d+\/\d+)$/.test(w)) ||
    (!suffix && !/^HIGHWAY \d+( AND \d+)?$/.test(m[2]))
  )
    throw Error('Unsupported street format');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: null,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: m[4],
    state_code: 'CO',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Mesa',
    country_code: 'US',
  };
}

const layer =
  'https://mcgis.mesacounty.us/arcgis/rest/services/maps/ParcelOnly4Query/MapServer/0/query';
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARCEL_NUM !== id ||
    a.PARCELNUM !== id.replaceAll('-', '') ||
    !/^R\d{6,}$/.test(a.ACCOUNTNO)
  )
    throw invalidSourceRecord;
  const site = address(
    clean(a.LOCATION) +
      ', ' +
      clean(a.SITUS_CITY) +
      ', ' +
      clean(a.SITUS_STATE) +
      ' ' +
      clean(a.SITUS_ZIP),
  );
  for (const [k, v] of Object.entries({
    STRNUMBER: site.street_number,
    STRDIR: site.street_pre_directional_text,
    STRNAME: site.street_name,
    STRMODE: site.street_suffix_type,
    STRUNIT: site.unit_identifier,
  })) {
    if (clean(a[k]) !== clean(v).toUpperCase()) throw Error('Conflicting Mesa situs ' + k);
  }
  return { a, site };
}

function numeric(s) {
  const v = clean(s);
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(v)) throw Error('Invalid numeric field');
  return Number(v.replace(/[$,]/g, ''));
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures;
  if (caps.length !== 1 || caps[0].request.method !== 'GET')
    throw Error('Expected one Mesa record');
  const { name, request } = caps[0];
  const data = readRecord(name, request, await readCapture(name));
  const { id, site, legal, url, usage, bldgs, point, zoning } = data;
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to });
  async function entity(type, key, fields) {
    await writeJson(key, fields);
    await link(type + '_has_source_http_request', key, 'source_http_request');
  }
  await writeJson('source_http_request', request);
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural', 'Recreational'].includes(usage))
    prop.property_usage_type = usage;
  if (zoning) prop.zoning = zoning;
  if (data.a.TOTNOBLDGS > 0) prop.build_status = 'Improved';
  if (bldgs.length === 1) {
    const b = bldgs[0];
    if (+b.units > 0 && Number.isInteger(+b.units)) prop.number_of_units = +b.units;
    if (/^(?:1[789]|20)\d\d$/.test(b.ayb)) prop.property_structure_built_year = +b.ayb;
    if (/^(?:1[789]|20)\d\d$/.test(b.eyb)) prop.property_effective_built_year = +b.eyb;
    if (+b.area >= 10 && Number.isInteger(+b.area)) prop.area_under_air = String(b.area);
  }
  const lot = legal.match(/^LOT (\w+)\b/);
  const block = legal.match(/\bBL(?:OC)?K (\w+)\b/);
  const survey = legal.match(/\bSEC (\d{1,2}) (\d+[NS]) (\d+[EW])\b/);
  const sub = legal.match(/^LOT \w+ (?:BLK \w+ )?(.+? (?:SUBDIVISION|ESTATES))\b/);
  if (sub) prop.subdivision = sub[1];
  await entity('property', 'property', prop);
  await entity('normalized_address', 'normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  await entity('location', 'location', {
    lot: lot?.[1] ?? null,
    block: block?.[1] ?? null,
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    ...point,
  });
  await link('property_has_location', 'property', 'location');
  await entity('file', 'file', { name: 'Mesa County parcel ' + id, original_url: url });
  await link('property_has_file', 'property', 'file');
  return { ...data, link, entity };
}

function readRecord(name, request, body) {
  const q = request.multiValueQueryString;
  const id = /^PARCEL_NUM='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (
    name !== 'parcel' ||
    request.url !== layer ||
    q?.where?.length !== 1 ||
    Object.keys(q).length !== 5 ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'true' || q.outSR?.join() !== '4326' ||
    q.f?.join() !== 'json'
  )
    throw invalidSourceRecord;
  const { a, site } = select(JSON.parse(body), id);
  const bldgs = [];
  if (a.TOTNOBLDGS === 1)
    bldgs.push({
      units: a.TOTNOUNITS,
      ayb: a.AYB1ST,
      eyb: a.EFFYRBLT1ST,
      area: a.TOTHTSQF,
      beds: a.BDRMS1ST,
      baths: a.BTHS1ST,
      style: a.ARCH1ST,
    });
  const url =
    layer +
    '?where=' +
    encodeURIComponent(q.where[0]).replaceAll("'", '%27') +
    '&outFields=%2A&returnGeometry=true&outSR=4326&f=json';
  // LEGAL is capped by the service, and LOT/BLOCK are parcel segments, not plat identifiers.
  const legal = clean(a.LEGAL).length >= 254 ? '' : clean(a.LEGAL);
  return {
    a,
    site,
    id,
    usage: a.PROPTYPE,
    legal,
    url,
    bldgs,
    zoning: clean(a.ZONING),
    acres: a.Acres,
    owners: [a.OWNER, a.JTOWNER],
    mailing: [a.MAILING, a.MAILING_CITY, a.MAILING_ST + ' ' + a.MAILING_ZIP].join(', '),
  };
}

function transfers({ a }) {
  if (a.SDATE == null) return [];
  if (
    !Number.isSafeInteger(a.SDATE) ||
    a.SDATE === 0 ||
    a.SDATE < Date.UTC(1800, 0, 1) ||
    a.SDATE === Date.UTC(1899, 11, 30) ||
    a.SDATE % 86400000 !== 0
  )
    throw invalidSourceRecord;
  const sale = { ownership_transfer_date: new Date(a.SDATE).toISOString().slice(0, 10) };
  const ref = clean(a.SRECPT);
  const book = /^(\d+)\/(\d+)$/.exec(ref);
  const deed = book
    ? { book: book[1], page: book[2] }
    : /^(?!0+$)\d+$/.test(ref)
      ? { instrument_number: ref }
      : null;
  // Never use the time-adjusted sale or infer allocation from an associated parcel.
  if (
    a.SPRICE > 0 &&
    deed &&
    !clean(a.ASSOCPAR) &&
    /^Q(?:V|F)?$/.test(a.SQUAL) &&
    !/(?:MULTI|BULK|PACKAGE|INCL.*PARCEL)/i.test(clean(a.LEGAL))
  )
    sale.purchase_price_amount = numeric(a.SPRICE);
  return [{ sale, deed }];
}

async function mapPreparedRecord(args) {
  const c = await context(args);
  const rows = transfers(c);
  if (!rows.length) throw invalidSourceRecord;
  // The schema permits only one property and file edge. Every row links to its source.
  for (const [i, { sale }] of rows.entries()) {
    const key = 'sales_history_' + i;
    await c.entity('sales_history', key, sale);
    if (i === 0) {
      await c.link('property_has_sales_history', 'property', key);
      await c.link('sales_history_has_file', key, 'file');
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
