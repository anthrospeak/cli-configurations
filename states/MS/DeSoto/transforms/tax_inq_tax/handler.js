const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  // A possessive ending in 'S otherwise looks like a cardinal in the normalized schema.
  const name = parts.join(' ').replace(/([A-Z])'S\b/g, '$1S');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
// DeSoto public Real Property Appraisal. LRLOC* are the displayed property
// address. LRMADD and LINCOF are owner contact fields, never situs.
const url = 'https://inq.dsmgov.com/prontotax';
const selector = (q) => q?.parcel_number?.[0];
const text = (x) => clean(String(x ?? '').replace(/<\/?br\s*\/?>/gi, ' '));
async function read(id, get) {
  const client = { client_id: '11885', system: 'applications' };
  const app = { ...client, pgm: 'RealPropertyAppraisal', parcel_number: id };
  const root = await get('record', { ...app, action: 'getRec' });
  const a = root.data;
  check(
    root.success === true && a?.RECTYPE === 'R' && a.LRSTID === id,
    'Missing or conflicting appraisal',
  );
  check(
    typeof a.LRLOCN === 'string' &&
      /^\d+[A-Z]?$/.test(a.LRLOCN.trim()) &&
      typeof a.LRLOCS === 'string' &&
      typeof a.LRLOCC === 'string',
    'Incomplete situs fields',
  );
  const address = site(a.LRLOCN + ' ' + a.LRLOCS, a.LRLOCC);
  const legal = text(a.LRDESC);
  const lot = legal.match(/\bLOT (\d+[A-Z]?)$/i)?.[1] || null;
  const location = {
    section: clean(a.LRSECT) || null,
    township: clean(a.LRTWN) || null,
    range: clean(a.LRRNGE) || null,
    lot,
    block: null,
  };
  const uses = [a.LRUSE1, a.LRUSE2].filter((x) => x && x !== '0 -');
  const single =
    uses.length &&
    uses.every((x) =>
      /^111[01] - ONE FAMILY UNIT(?:-OWNER OCCUPIED)?$/.test(x),
    );
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: clean(a.SBNAME) || null,
  };
  if (single)
    Object.assign(property, {
      number_of_units: 1,
      property_usage_type: 'Residential',
    });
  const out = { property, address, location, sources: ['record'] };
  // Follow the same parcel's View Current Tax Bill and Prior Year controls.
  const receipt = root.currentRpCollectionReceipt;
  check(
    root.hasRpCollections === true && /^R:\d{4}:\d+:\d+$/.test(receipt),
    'Missing current receipt',
  );
  const [record_type, tax_year, receipt_number, sub_number] =
    receipt.split(':');
  const bill = { ...client, pgm: 'CombinedCollection' };
  out.taxes = [];
  let previous = null;
  for (let i = 0; i < 100; i++) {
    const query =
      i === 0
        ? {
            action: 'getRec',
            record_type,
            tax_year,
            receipt_number,
            sub_number,
          }
        : { action: 'getPrior', parcel_number: id, tax_year: previous };
    const key = 'bill' + i;
    const doc = await get(key, { ...bill, ...query });
    if (
      i > 0 &&
      doc.success === false &&
      doc.message === 'No record found.' &&
      !doc.data
    )
      return out;
    const b = doc.data;
    // Prior Year also traverses land redemption entries. Their PADDR
    // belongs to the payee. Keep the evidence but never treat it as a roll.
    if (
      i &&
      doc.success === true &&
      b?.RECTYPE === 'L' &&
      b.PARCEL === id &&
      Number.isInteger(b.YEAR) &&
      b.YEAR >= 1900 &&
      b.YEAR < previous
    ) {
      previous = b.YEAR;
      continue;
    }
    check(
      doc.success === true &&
        b?.RECTYPE === 'R' &&
        b.PARCEL === id &&
        (!doc.assessmentParcelNumber || doc.assessmentParcelNumber === id) &&
        Number.isInteger(b.YEAR) &&
        b.YEAR >= 1900 &&
        (i === 0
          ? ['R', b.YEAR, b.REC, b.SUB].join(':') === receipt
          : b.YEAR < previous),
      'Conflicting bill or year',
    );
    const [street, town, ...extra] = String(b.PADDR).split(',').map(clean);
    // Older bills truncate the city to fit PADDR. Never accept a truncated street.
    check(
      !extra.length &&
        street === clean(a.LRLOCN + ' ' + a.LRLOCS) &&
        (town === undefined ||
          (town.length >= 3 &&
            clean(a.LRLOCC).startsWith(town) &&
            (town === clean(a.LRLOCC) || b.PADDR.length >= 29))),
      'Tax situs mismatch ' + b.YEAR,
    );
    check(
      [
        b.RAPIMV,
        b.RAPCUV,
        b.RAPUNV,
        b.RTOTAP,
        b.RTOTAS,
        b.RMLRT,
        b.RNETTX,
        b.HSVAL,
      ].every((v) => Number.isFinite(v) && v >= 0) &&
        b.RAPIMV + b.RAPCUV + b.RAPUNV === b.RTOTAP,
      'Invalid tax breakdown ' + b.YEAR,
    );
    out.taxes.push({ key, b });
    previous = b.YEAR;
  }
  throw Error('Unterminated prior tax history');
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const q = caps[0]?.request?.multiValueQueryString;
  const id = selector(q);
  check(pin(id), 'Missing direct parcel query');
  const keys = new Map();
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const data = await read(id, async (name, fields) => {
    const c = caps.find((x) => x.name === name),
      r = c?.request,
      p = r?.multiValueQueryString;
    check(
      !keys.has(name) &&
        r?.method === 'GET' &&
        r.url === url &&
        r.body == null &&
        p &&
        Object.keys(p).length === Object.keys(fields).length &&
        Object.entries(fields).every(
          ([k, v]) =>
            Array.isArray(p[k]) && p[k].length === 1 && p[k][0] === String(v),
        ),
      'Unexpected query for ' + name,
    );
    const doc = ctx.input.capture_documents?.[name];
    check(doc, 'Missing embedded ' + name);
    const req = 'source_http_request_' + name;
    keys.set(name, req);
    await ctx.writeJson(req, r);
    await link('source_http_request_has_source_document', req, doc);
    return JSON.parse(ctx.readCaptureBytes(name).toString());
  });
  check(keys.size === caps.length, 'Unexpected captures');
  async function entity(type, fields, source = 'record', index = '') {
    const name = type + index;
    await ctx.writeJson(name, fields);
    for (const s of [].concat(source))
      await link(type + '_has_source_http_request', name, keys.get(s));
    return name;
  }
  const attach = async (type, fields, source, index) =>
    link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      await entity(type, fields, source, index),
    );
  await entity('property', data.property, data.sources);
  await attach('normalized_address', data.address);
  await attach('location', data.location);
  for (const { b, key } of data.taxes) {
    const tax = await entity(
      'tax',
      {
        tax_year: b.YEAR,
        property_building_amount: b.RAPIMV,
        property_land_amount: b.RAPCUV + b.RAPUNV,
        property_market_value_amount: b.RTOTAP,
        property_assessed_value_amount: b.RTOTAS,
        millage_rate: Number((b.RMLRT * 1000).toFixed(6)),
        yearly_tax_amount: b.RNETTX,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      key,
      '_' + b.YEAR,
    );
    await link('property_has_tax', 'property', tax);
    const file = await entity(
      'file',
      {
        name: 'DeSoto County tax bill ' + b.RECEIPT,
        original_url:
          'https://inq.dsmgov.com/CombinedCollection/?client=11885&receipt=' +
          encodeURIComponent(['R', b.YEAR, b.REC, b.SUB].join(':')),
        file_format: null,
      },
      key,
      '_' + b.YEAR,
    );
    await link('property_has_file', 'property', file);
    await link('tax_has_file', tax, file);
    if (b.HSVAL > 0) {
      const ex = await entity(
        'tax_exemption',
        {
          tax_year: b.YEAR,
          exemption_type: 'Homestead',
          exemption_value: b.HSVAL,
        },
        key,
        '_' + b.YEAR,
      );
      if (key === 'bill0') await link('tax_has_exemptions', tax, ex);
    }
  }
}




async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
