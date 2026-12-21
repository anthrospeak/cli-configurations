const url =
  'https://services8.arcgis.com/LtjAOW49t0cQdmjH/arcgis/rest/services/Walton_Parcels/FeatureServer/157/query';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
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
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test([name, unit, city].join(' ')) ||
    /\b(?:P O BOX|PO BOX|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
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
    route_number: null,
  };
}

const valid = (id) => /^[A-Z][A-Z0-9]{7,10}$/.test(id);
const query = (id) => ({
  where: ["Parcel_No='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function record(data, id) {
  const row = data.features?.[0],
    a = row?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.Parcel_No !== id ||
    a.qPub_Link !==
      'https://qpublic.schneidercorp.com/Application.aspx?App=waltonCountyGA&Layer=Parcels&PageType=Report&KeyValue=' +
        id ||
    (a.no_release != null && a.no_release !== 0)
  )
    throw invalidSourceRecord;
  return a;
}
function site(a) {
  // City, state and owner ZIP are mailing fields. Only the parcel's own ZIP is eligible.
  const zip = clean(a.zip),
    unit = clean(a.unit),
    kind = clean(a.unittype);
  if (
    !Number.isInteger(a.house_no) ||
    a.house_no <= 0 ||
    clean(a.extension) ||
    (kind && (!unit || !/^(?:UNIT|APT|STE|SUITE|#)$/.test(kind))) ||
    (zip && !/^3\d{4}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    ...address(
      String(a.house_no),
      clean(a.stdirect),
      clean(a.street_nam),
      clean(a.sttype),
      clean(a.quad),
      unit,
      null,
      zip,
    ),
    county_name: 'Walton',
  };
}

// WinGAP REALPROP in the CAMA Data Dictionary defines HISTYR1..3 as
// current roll year minus 2, 3 and 4. DATENOW is an edit timestamp.
function annual(a) {
  const prefix = a.Parcel_No.slice(0, 5);
  const map = clean(a.Map);
  const compact = prefix.replace(/^([A-Z]{2})0(\d[A-Z0-9])$/, '$1$2');
  if (
    !map ||
    (map !== prefix && map !== compact) ||
    clean(a.Block) ||
    !/^\d{1,3}$/.test(clean(a.Parcel)) ||
    a.CAMA_Match !== 'YES' ||
    a.no_release !== 0 ||
    a.acctstatus !== -1 ||
    clean(a.Par_Label) !== clean(a.Parcel) + clean(a.SubParcel) ||
    a.Parcel_No !==
      prefix +
        clean(a.Parcel).padStart(3, '0') +
        (clean(a.SubParcel) ? clean(a.SubParcel).padEnd(3, '0') : '')
  )
    throw invalidSourceRecord;
  const years = [];
  for (let i = 1; i <= 3; i++) {
    const y = a['histyr' + i],
      v = a['histval' + i];
    if (!Number.isInteger(y) || y < 1900 || y > 2100 || y !== a.histyr1 + 1 - i)
      throw Error('Inconsistent valuation year series');
    years.push([y, v]);
  }
  years.unshift([a.histyr1 + 2, a.curr_val], [a.histyr1 + 1, a.prev_val]);
  return years.map(([tax_year, v], i) => {
    if (!Number.isSafeInteger(v) || v <= 0) throw Error('Missing or invalid annual valuation');
    const tax = {
      tax_year,
      property_market_value_amount: v,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (i === 0) {
      const parts = [a.a_value, a.p_value, a.fmvres, a.fmvcom, a.fmvacc];
      if (
        !parts.every((x) => Number.isSafeInteger(x) && x >= 0) ||
        parts.reduce((s, x) => s + x, 0) !== v
      )
        throw Error('Current land and improvements do not reconcile');
      tax.property_land_amount = a.a_value + a.p_value;
      // The schema includes improvements, including accessories.
      tax.property_building_amount = a.fmvres + a.fmvcom + a.fmvacc;
    }
    return tax;
  });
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
    if (doc) await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (location) await link('property_has_location', 'property', await entity('location', location));
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

function read(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const q = c?.request?.multiValueQueryString;
  const id = /^Parcel_No='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (
    extra.length ||
    c?.name !== 'parcel' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    !id ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(ctx.readCaptureBytes(c.name).toString());
  const a = record(data, id);
  const fields = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.legal_desc?.trim() || null,
  };
  if (clean(a.zoningcode)) fields.zoning = a.zoningcode.trim();
  if (clean(a.subd_name)) fields.subdivision = a.subd_name.trim();
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&');
  return { a, data, fields, href, id, ...writer(ctx, c) };
}

async function mapPreparedRecord(ctx) {
  const { a, data, fields, href, id, property, link, entity } = read(ctx);
  const values = annual(a);
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[
    clean(a.digclass)
  ];
  if (usage) fields.property_usage_type = usage;
  const location = {
    ...point(data),
    lot: clean(a.subd_lot) || null,
    block: clean(a.subd_blk) || null,
    section: null,
    township: null,
    range: null,
  };
  await property(fields, site(a), location, 'Social Circle GIS Walton parcel ' + id, href);
  // The GIS row publishes this report link. No request to qPublic is made.
  await link(
    'property_has_file',
    'property',
    await entity(
      'file',
      { name: 'Walton qPublic report link ' + id, original_url: a.qPub_Link, file_format: null },
      '_report',
    ),
  );
  for (const tax of values) {
    const name = await entity('tax', tax, '_' + tax.tax_year);
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file');
  }
}
// Social Circle clips some parcels at the municipal boundary. Choose an
// interior point of the published feature, not a centroid of the full lot.
function point(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4 || ring[0].join() !== ring.at(-1).join())
      throw invalidSourceRecord;
    for (const p of ring) {
      if (
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -84.1 ||
        p[0] > -83.4 ||
        p[1] < 33.5 ||
        p[1] > 34
      )
        throw Error('Invalid Walton coordinates');
    }
  }
  let width = 0,
    best;
  for (const ring of rings) {
    const ys = ring.map((p) => p[1]),
      latitude = (Math.min(...ys) + Math.max(...ys)) / 2;
    const cuts = [];
    for (const path of rings)
      for (let i = 1; i < path.length; i++) {
        const [x, y] = path[i - 1],
          [u, v] = path[i];
        if (y > latitude !== v > latitude) cuts.push(x + ((u - x) * (latitude - y)) / (v - y));
      }
    cuts.sort((x, y) => x - y);
    for (let i = 1; i < cuts.length; i += 2)
      if (cuts[i] - cuts[i - 1] > width) {
        width = cuts[i] - cuts[i - 1];
        best = { latitude, longitude: (cuts[i] + cuts[i - 1]) / 2 };
      }
  }
  if (!best) throw Error('No interior location for tax parcel');
  return best;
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
