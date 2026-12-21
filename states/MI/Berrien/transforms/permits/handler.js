const service =
  'https://services5.arcgis.com/v2WhhBBaFU3T6oWm/arcgis/rest/services/';
const pinOK = (s) =>
  typeof s === 'string' && /^11-\d{2}-\d{4}-\d{4}-\d{2}-\d$/.test(s);
function query(path, where, fields, options = {}) {
  return {
    url: service + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
      ...options,
    },
  };
}
function one(data, fields) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null;
  const a = data.features[0]?.attributes;
  return a && Object.keys(a).sort().join() === fields.split(',').sort().join()
    ? a
    : null;
}
const parcelFields =
  'PIN,Propaddrnu,propaddrdi,propstre_1,propStre_2,Full_Address,propcity,propstate,propzip,propclass,Acres';
function parcelRequest(pin) {
  return query(
    'Berrien_County_Parcels_2024/FeatureServer/1',
    "PIN='" + pin + "'",
    parcelFields,
    { returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'] },
  );
}
// Two township layers of the BCBIT fiber map. The countywide copy overlaps
// Watervliet. A route permit can be associated with more than one PIN.
const townships = ['hagar', 'watervliet'];
const fiberFields = 'PIN,PermitNumber,DatePermitIssued';
const layer = (town) => town + '_twp_permits_20230419/FeatureServer/0';
function validDay(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function fiberKey(town, a) {
  if (
    !townships.includes(town) ||
    !pinOK(a?.PIN) ||
    typeof a.PermitNumber !== 'string' ||
    !/^U-\d{4}-\d+$/.test(a.PermitNumber) ||
    !Number.isSafeInteger(a.DatePermitIssued) ||
    a.DatePermitIssued % 86400000 !== 0 ||
    a.DatePermitIssued <= 0 ||
    a.DatePermitIssued > Date.now()
  )
    return null;
  return [
    town,
    a.PIN,
    a.PermitNumber,
    new Date(a.DatePermitIssued).toISOString().slice(0, 10),
  ].join('_');
}
function fiberRequest(key) {
  if (typeof key !== 'string') return null;
  const [town, pin, num, day] = key.split('_');
  if (
    !validDay(day) ||
    fiberKey(town, {
      PIN: pin,
      PermitNumber: num,
      DatePermitIssued: Date.parse(day),
    }) !== key
  )
    return null;
  return query(
    layer(town),
    "PIN='" +
      pin +
      "' AND PermitNumber='" +
      num +
      "' AND DatePermitIssued = DATE '" +
      day +
      "'",
    fiberFields,
  );
}
function same(actual, expected) {
  const q = actual?.multiValueQueryString,
    fields = expected?.multiValueQueryString;
  return (
    !!fields &&
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
    !!q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}
const clean = (s) =>
  typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '';
const directions = /^(N|S|E|W|NE|NW|SE|SW)$/;
const suffixes =
  'Ctr Rd Ter Pkwy Lndg Trl Hwy Way Cres Blvd Cir Dr Ct Ave Ln Pl St Sq Trce Rdg Blf Cv Pt Loop'.split(
    ' ',
  );
function address(a) {
  const pre = clean(a.propaddrdi),
    street = clean(a.propstre_1),
    suffix = clean(a.propStre_2),
    city = clean(a.propcity);
  const full = clean(a.Full_Address);
  if (
    !Number.isSafeInteger(a.Propaddrnu) ||
    a.Propaddrnu < 1 ||
    a.Propaddrnu > 99999 ||
    !street ||
    [a.propaddrdi, a.propStre_2].some(
      (x) => x != null && typeof x !== 'string',
    ) ||
    (pre && !directions.test(pre)) ||
    full !== [a.Propaddrnu, pre, street, suffix].filter(Boolean).join(' ') ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    a.propstate !== 'MI' ||
    !Number.isInteger(a.propzip) ||
    !/^49[01]\d\d$/.test(String(a.propzip)) ||
    /\b(UNKNOWN|VACANT|NONE|NULL|TBD|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|VARIOUS|MULTIPLE|UNKN|UNK|N A|NA|TEST|NO ADDRESS|NO NAME|NO SITUS|NOT ASSIGNED|P O BOX|PO BOX|LOT|PARCEL|X+)\b/.test(
      (full + ' ' + city).replaceAll('.', ''),
    )
  )
    return null;
  // secondaryu follows the assessing unit. Only an explicit street-line
  // designator identifies an apartment or suite.
  const line = [street, suffix].filter(Boolean).join(' ');
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const post =
    words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null;
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    HIGHWAY: 'Hwy',
    BOULEVARD: 'Blvd',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
    PLACE: 'Pl',
  };
  const token = words.at(-1);
  const type =
    suffixes.find((t) => t.toUpperCase() === token) ?? aliases[token] ?? null;
  if (type) words.pop();
  const name = words.join(' '),
    route = /^(?:US|M|US HWY|STATE HWY)[ -](\d+[A-Z]?)$/.exec(name);
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (!type && !route && name !== 'BROADWAY') ||
    /\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    /^(?:0+|\d+-\d+)$/.test(unit)
  )
    return null;
  return {
    street_number: String(a.Propaddrnu),
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
    city_name: city,
    state_code: a.propstate,
    postal_code: String(a.propzip),
    plus_four_postal_code: null,
    county_name: 'Berrien',
    country_code: 'US',
  };
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    caps = archive?.captures;
  if (!Array.isArray(caps)) return ctx.block('UNSUPPORTED_ARCHIVE');
  if (
    caps.length !== required.length ||
    required.some((name) => !caps.some((c) => c?.name === name))
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (required.some((name) => !ctx.input.capture_documents?.[name]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  const data = {},
    requests = {};
  for (const c of caps) {
    try {
      data[c.name] = JSON.parse(ctx.readCaptureBytes(c.name).toString());
    } catch {
      return ctx.reject('INVALID_JSON');
    }
    if ([429, 502, 503, 504].includes(data[c.name]?.error?.code))
      return ctx.retry('TEMPORARY_SOURCE_ERROR');
    requests[c.name] = c.request;
  }
  const a = one(data.parcels, parcelFields),
    pin = a?.PIN;
  if (
    !pinOK(pin) ||
    !same(requests.parcels, parcelRequest(pin)) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== pin)
  )
    return ctx.reject('INVALID_PARCEL_EVIDENCE');
  const record = verify(archive, data, requests, a);
  if (!record) return ctx.reject('INVALID_RECORD_EVIDENCE');
  if (a.Propaddrnu === 0 && /^0(?: |$)/.test(clean(a.Full_Address)))
    return ctx.skip('UNNUMBERED_PARCEL');
  const site = address(a);
  if (!site) return ctx.reject('MISSING_OR_CONFLICTING_SITUS');
  const trace = (source, key, entity, field) =>
    ctx.map(source, ['features', 0, 'attributes', key], { entity, field });
  for (const [field, value] of Object.entries(site)) {
    if (!value || ['country_code', 'county_name'].includes(field)) continue;
    const column =
      {
        street_number: 'Propaddrnu',
        street_pre_directional_text: 'propaddrdi',
        city_name: 'propcity',
        state_code: 'propstate',
        postal_code: 'propzip',
      }[field] ?? 'Full_Address';
    trace('parcels', column, 'normalized_address', field);
  }
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of caps) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = 'parcels', name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await entity('normalized_address', site);
  trace('parcels', 'PIN', 'parcel', 'parcel_identifier');
  await entity('parcel', { parcel_identifier: pin });
  await publish({ ctx, trace, link, entity, requests, a, record });
}
const required = ['parcels', 'fiber'];
function verify(archive, data, requests, a) {
  const key = archive.request_identifier,
    m = archive.assembly;
  if (
    !same(requests.fiber, fiberRequest(key)) ||
    m?.record_key !== key ||
    m.dataset !== 'projects' ||
    m.assembler !== 'by_pin' ||
    !Array.isArray(m.sources) ||
    m.sources.length !== 2
  )
    return null;
  const job = one(data.fiber, fiberFields);
  if (job?.PIN !== a.PIN || fiberKey(key.split('_')[0], job) !== key)
    return null;
  for (const c of archive.captures) {
    const p = c.provenance,
      s = m.sources.find((v) => v?.source_id === c.name);
    if (
      !s ||
      s.key !== (c.name === 'parcels' ? a.PIN : key) ||
      p?.source_id !== c.name ||
      p.original_name !== c.name ||
      p.input_key !== s.key ||
      !/^[a-f0-9]{64}$/.test(s.sha256) ||
      p.input_sha256 !== s.sha256 ||
      !same(p.original_request, c.request)
    )
      return null;
  }
  return job;
}
async function publish({ trace, link, entity, requests, record }) {
  // The map establishes a permit-to-parcel association, not a connection,
  // building project, completion, contractor, or current status.
  trace('fiber', 'PIN', 'parcel', 'parcel_identifier');
  trace('fiber', 'PermitNumber', 'property_improvement', 'permit_number');
  trace(
    'fiber',
    'DatePermitIssued',
    'property_improvement',
    'permit_issue_date',
  );
  const job = await entity(
    'property_improvement',
    {
      permit_number: record.PermitNumber,
      permit_issue_date: new Date(record.DatePermitIssued)
        .toISOString()
        .slice(0, 10),
      improvement_type: null,
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    },
    'fiber',
  );
  await link(
    'parcel_has_source_http_request',
    'parcel',
    'source_http_request_fiber',
  );
  await link('parcel_has_property_improvement', 'parcel', job);
  await link('property_improvement_has_address', job, 'normalized_address');
  await link(
    'property_improvement_has_file',
    job,
    await entity(
      'file',
      {
        name: 'Berrien County fiber construction permit map',
        original_url: href(requests.fiber),
      },
      'fiber',
    ),
  );
}
