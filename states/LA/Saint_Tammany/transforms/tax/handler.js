// STPAO certified 2026 assessments. Return only an explicit standalone homestead
// designation. Null does not establish that a parcel has no exemptions.
const url =
  'https://services5.arcgis.com/Ph2T7y7nG3DrfrQ1/arcgis/rest/services/2026_STPAO_Certified_Tax_Roll_view/FeatureServer/0/query';
const fields = [
  'assessment_num',
  'physical_address1',
  'property_description',
  'lot_no',
  'block_no',
  'tax_year',
];
const validId = (id) =>
  typeof id === 'string' && /^(?!0+$)[0-9]{1,6}$/.test(id);
const query = (id) => ({
  where: ["assessment_num='" + id + "'"],
  outFields: [
    fields.join(',') +
      ",CASE WHEN exempt_type = 'HOMESTEAD' THEN 'HOMESTEAD' ELSE NULL END AS homestead",
  ],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function assessment(data, id) {
  const names = [...fields, 'homestead'];
  if (
    data?.error ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    (data.exceededTransferLimit !== undefined &&
      data.exceededTransferLimit !== false) ||
    !Array.isArray(data.fields) ||
    data.fields.length !== names.length
  )
    return null;
  const a = data.features[0]?.attributes;
  if (
    a?.assessment_num !== id ||
    a.tax_year !== 2026 ||
    ![null, 'HOMESTEAD'].includes(a.homestead) ||
    Object.keys(a).length !== names.length ||
    !names.every(
      (k) =>
        Object.hasOwn(a, k) &&
        data.fields.some((f) => f?.name === k) &&
        (k === 'tax_year' || a[k] === null || typeof a[k] === 'string'),
    )
  )
    return null;
  return a;
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ') || null;
const directions = /^(N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'Aly Ave Blf Blvd Bnd Br Cir Crst Ct Cv Dr Ext Fls Gln Grv Hl Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const long = {
  AV: 'Ave',
  AVENUE: 'Ave',
  STREET: 'St',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  LANE: 'Ln',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  PARKWAY: 'Pkwy',
  BOULEVARD: 'Blvd',
  TRACE: 'Trce',
  COVE: 'Cv',
  PLACE: 'Pl',
  TRAIL: 'Trl',
};
function situs(raw) {
  if (!raw || /[\r\n]/.test(raw)) return null;
  const s = clean(raw)?.toUpperCase();
  if (
    !s ||
    /\b(?:PO BOX|P O BOX|BLDG|TRLR|LOT|PARCEL|BLK|BLOCK|UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|ADDRESS|MULTIPLE|VARIOUS|TBD|NONE|NA|N A|NULL|VACANT|TEST|PENDING|MISSING|REDACTED|AND|OR|X+)\b/.test(
      s,
    )
  )
    return null;
  const m = /^([1-9][0-9]{0,5}[A-Z]?) (.+)$/.exec(s);
  if (!m || /^9{5}/.test(m[1])) return null;
  let line = m[2];
  const head = /^(?:APT |UNIT |STE |SUITE |# ?)([0-9A-Z]+) /.exec(line);
  const tail = / (?:APT |UNIT |STE |SUITE |# ?)([0-9A-Z]+)$/.exec(line);
  if ((head && tail) || /\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) return null;
  const unit = head?.[1] || tail?.[1] || null;
  if (unit && /^(?:0+|UNIT|APT|STE|SUITE)$/.test(unit)) return null;
  if (head) line = line.slice(head[0].length);
  if (tail) line = line.slice(0, tail.index);
  const words = line.split(' ');
  const pre = directions.test(words[0]) ? words.shift() : null;
  const post = directions.test(words.at(-1)) ? words.pop() : null;
  const suffix =
    long[words.at(-1)] ||
    suffixes.find((x) => x.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const name = words.join(' ');
  const route = /^(?:(?:LA|US|STATE) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
    name,
  );
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    (!suffix && !route) ||
    words.some((w) => directions.test(w)) ||
    /\b(?:APT|UNIT|STE|SUITE|DR|DRIVE|LANE|LN|RD|ROAD|AVE|AVENUE|STREET|CIR|BLVD|COURT|CT)\b/.test(
      name,
    )
  )
    return null;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'St. Tammany',
    state_code: 'LA',
    country_code: 'US',
  };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (
    !Array.isArray(archive?.captures) ||
    archive.captures.length !== 1 ||
    archive.captures[0]?.name !== 'roll'
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.roll)
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = archive.captures[0].request;
  const q = request?.multiValueQueryString;
  const id = /^assessment_num='([0-9]+)'$/.exec(q?.where?.[0])?.[1];
  if (
    !validId(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('INVALID_SELECTOR');
  const expected = query(id);
  if (
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 3 ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    return ctx.reject('INVALID_REQUEST');
  const raw = ctx.readCaptureBytes('roll').toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('MALFORMED_ROLL');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code))
    return ctx.retry('ROLL_TEMPORARY');
  const a = assessment(data, id);
  if (!a) return ctx.reject('INVALID_ASSESSMENT');
  const site = situs(a.physical_address1);
  if (!site) return ctx.reject('MISSING_OR_AMBIGUOUS_SITE');
  if (!a.homestead) return ctx.skip('NO_STANDALONE_HOMESTEAD');
  const trace = (key, entity, field) =>
    ctx.map('roll', ['features', 0, 'attributes', key], { entity, field });
  const description = clean(a.property_description);
  const legal =
    description && !/^(?:UNKNOWN|N\/A|NONE|NULL|[-. ]+)$/i.test(description)
      ? description
      : null;
  const location = {
    section: null,
    range: null,
    township: null,
    lot: null,
    block: null,
  };
  for (const [key, field] of [
    ['lot_no', 'lot'],
    ['block_no', 'block'],
  ]) {
    const v = clean(a[key]);
    if (
      v &&
      /^[A-Z0-9]+$/i.test(v) &&
      !/^(?:NONE|UNKNOWN|NULL|NA|0+)$/i.test(v)
    ) {
      location[field] = v;
      trace(key, 'location', field);
    }
  }
  trace('assessment_num', 'property', 'parcel_identifier');
  if (legal)
    trace(
      'property_description',
      'property',
      'property_legal_description_text',
    );
  for (const [field, v] of Object.entries(site))
    if (v && !['county_name', 'state_code', 'country_code'].includes(field))
      trace('physical_address1', 'normalized_address', field);
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  const source = 'source_http_request';
  async function entity(type, value) {
    await ctx.writeJson(type, value);
    await link(type + '_has_source_http_request', type, source);
    return type;
  }
  await ctx.writeJson(source, request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.roll,
  );
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  });
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  if (location.lot || location.block)
    await link(
      'property_has_location',
      'property',
      await entity('location', location),
    );
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&');
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'St. Tammany Parish Assessor’s Office 2026 certified tax roll',
      original_url: href,
    }),
  );

  if (a.homestead) {
    trace('tax_year', 'tax', 'tax_year');
    await link(
      'property_has_tax',
      'property',
      await entity('tax', {
        tax_year: a.tax_year,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }),
    );
    await link('tax_has_file', 'tax', 'file');
    trace('homestead', 'tax_exemption', 'exemption_type');
    trace('tax_year', 'tax_exemption', 'tax_year');
    await link(
      'tax_has_exemptions',
      'tax',
      await entity('tax_exemption', {
        exemption_type: 'Homestead',
        tax_year: a.tax_year,
      }),
    );
  }
}
