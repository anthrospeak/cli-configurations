// Olmsted County GIS planning records. DATE_OPENED is the listing date.
// A status date establishes issuance only while the status is Issued.
const url =
  'https://services7.arcgis.com/tC18nF87RnYBtzwI/arcgis/rest/services/Olmsted_County_Permits_Planner_Map_View/FeatureServer/0/query';
const fields =
  'RECORD_ID,DATE_OPENED,RECORD_TYPE_GP,RECORD_TYPE,RECORD_STATUS,DATE_STATUS,PARCEL,ADDRESS'.split(
    ',',
  );
const day = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validId = (id) =>
  typeof id === 'string' && /^O\d{2}-\d{4}[A-Z]{2,4}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [`RECORD_ID='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
const types = {
  'Commercial Building (Addition)': ['BuildingAddition', 'Addition'],
  'Commercial Building (New Building)': ['CommercialConstruction', 'New'],
  'Commercial Building (Alteration)': ['GeneralBuilding', 'Alteration'],
  'Residential Building (Addition)': ['BuildingAddition', 'Addition'],
  'Residential Building (New)': ['ResidentialConstruction', 'New'],
  'Residential Building (Alteration: Remodel, Re-Roof, Re-Siding)': [
    'GeneralBuilding',
    'Alteration',
  ],
  'Residential Building (Deck)': ['GeneralBuilding', null],
  'Demo Permit - Residential': ['Demolition', 'Remove'],
  'Manufactured Home': ['MobileHomeRV', null],
  'Manufactured Home (Park)': ['MobileHomeRV', null],
  'Well Construction': ['WellPermit', 'New'],
  'Well Sealing': ['WellPermit', null],
  'Well Monitoring': ['WellPermit', null],
  'Well Dewatering': ['WellPermit', null],
  'Residential Plumbing/Mechanical': [null, null],
  'Commercial Plumbing/Mechanical': [null, null],
  'Septic Treatment System Permit': [null, null],
};
function eligible(a) {
  return (
    a?.RECORD_TYPE_GP === 'Building' &&
    validId(a.RECORD_ID) &&
    Object.hasOwn(types, a.RECORD_TYPE) &&
    ['Issued', 'Finaled', 'Closed'].includes(a.RECORD_STATUS) &&
    typeof a.PARCEL === 'string' &&
    /^(?!0{12})\d{12}$/.test(a.PARCEL) &&
    typeof a.ADDRESS === 'string' &&
    a.ADDRESS.trim() !== '' &&
    day(a.DATE_OPENED) &&
    day(a.DATE_STATUS) &&
    a.DATE_STATUS >= a.DATE_OPENED
  );
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes;
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.RECORD_ID === id &&
    eligible(a) &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
      )
      .join('&')
  );
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  );
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || '';
const placeholder =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|UNAVAILABLE|BOX|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|LOT|UNDEFINED|UNKN|ADDRESS|N A|NA)\b/;
const validName = (s) =>
  /^[A-Z0-9][A-Z0-9 '.-]*$/.test(s) &&
  !placeholder.test(s) &&
  !/^0+$/.test(s) &&
  !/\b(?:N|S|W|E|NE|NW|SE|SW|UNIT|STE|APT|SUITE|BLDG|APARTMENT|AND)\b/.test(s);
const validCity = (s) => /^[A-Z][A-Z '.-]+$/.test(s) && !placeholder.test(s);
function writer(ctx, req, name) {
  const source = 'source_http_request_' + name;
  let n = 0;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n });
  const trace = (k, entity, field) =>
    ctx.map(name, ['features', 0, 'attributes', k], { entity, field });
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, source);
    return key;
  }
  async function begin() {
    await ctx.writeJson(source, req);
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents[name],
    );
  }
  return { link, put, trace, begin };
}
// Parse only an unambiguous street suffix and explicit postal locality.
// Keep the printed directional before the name, including numbered streets.
function address(text) {
  const m =
    /^([1-9]\d*) (?:(NE|NW|SE|SW|N|S|E|W) )?(.+), MN (55\d{3})(?:-(\d{4}))?$/.exec(
      clean(text),
    );
  if (!m) return null;
  const words = m[3].split(' '),
    matches = [];
  for (const suffix of 'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Xing Run Path Loop Terrace Drive Street Avenue Road Lane Court Circle Trail Place Parkway'.split(
    ' ',
  )) {
    const i = words.indexOf(suffix.toUpperCase());
    if (i < 1 || i === words.length - 1) continue;
    const name = words.slice(0, i).join(' '),
      city = words.slice(i + 1).join(' ');
    if (
      !validName(name) ||
      !validCity(city) ||
      /\b(?:UNIT|STE|SUITE|APT|BLDG|LOT|FLOOR|NE|NW|SE|SW|N|S|W|E)\b/.test(city)
    )
      continue;
    const abbr = {
      Terrace: 'Ter',
      Drive: 'Dr',
      Street: 'St',
      Avenue: 'Ave',
      Road: 'Rd',
      Lane: 'Ln',
      Court: 'Ct',
      Circle: 'Cir',
      Trail: 'Trl',
      Place: 'Pl',
      Parkway: 'Pkwy',
    };
    matches.push({
      country_code: 'US',
      state_code: 'MN',
      county_name: 'Olmsted',
      city_name: city,
      postal_code: m[4],
      plus_four_postal_code: m[5] || null,
      street_number: m[1],
      street_name: name,
      street_pre_directional_text: m[2] || null,
      street_post_directional_text: null,
      street_suffix_type: abbr[suffix] || suffix,
      unit_identifier: null,
      route_number: null,
    });
  }
  return matches.length === 1 ? matches[0] : null;
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    c = archive?.captures;
  if (
    !Array.isArray(c) ||
    c.length !== 1 ||
    c[0]?.name !== 'permit' ||
    !ctx.input.capture_documents?.permit
  )
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const req = c[0].request,
    id = /^RECORD_ID='([^']+)'$/.exec(
      req?.multiValueQueryString?.where?.[0],
    )?.[1];
  if (!validId(id) || !matches(req, id) || archive.sourceUrl !== href(req))
    return ctx.reject('PERMIT_REQUEST_MISMATCH');
  let d;
  try {
    d = JSON.parse(await ctx.readCapture('permit'));
  } catch {
    return ctx.reject('MALFORMED_CAPTURE');
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE');
  if (!exact(d, id)) return ctx.reject('INVALID_PERMIT');
  const a = d.features[0].attributes,
    site = address(a.ADDRESS);
  if (!site) return ctx.reject('AMBIGUOUS_PERMIT_SITUS');
  const [improvement_type, improvement_action] = types[a.RECORD_TYPE];
  const imp = {
    permit_number: id,
    improvement_type,
    improvement_action,
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  };
  if (a.RECORD_STATUS === 'Issued') {
    imp.improvement_status = 'Permitted';
    imp.permit_issue_date = a.DATE_STATUS;
  }
  if (a.RECORD_STATUS === 'Finaled') imp.improvement_status = 'Completed';
  if (a.RECORD_STATUS === 'Closed') imp.permit_close_date = a.DATE_STATUS;
  const { begin, link, put, trace } = writer(ctx, req, 'permit');
  const key = 'property_improvement';
  await begin();
  for (const [field, value] of Object.entries(site))
    if (value && field !== 'country_code' && field !== 'county_name')
      trace('ADDRESS', 'normalized_address', field);
  for (const [field, k] of Object.entries({
    permit_number: 'RECORD_ID',
    improvement_type: 'RECORD_TYPE',
    improvement_action: 'RECORD_TYPE',
    improvement_status: 'RECORD_STATUS',
    permit_issue_date: 'DATE_STATUS',
    permit_close_date: 'DATE_STATUS',
  }))
    if (imp[field]) trace(k, key, field);
  await put(key, imp);
  await link(
    'property_improvement_has_address',
    key,
    await put('normalized_address', site),
  );
  for (const type of ['parcel', 'property']) {
    trace('PARCEL', type, 'parcel_identifier');
    const value = { parcel_identifier: a.PARCEL };
    if (type === 'property')
      Object.assign(value, {
        property_type: 'LandParcel',
        property_legal_description_text: null,
      });
    await link(type + '_has_property_improvement', await put(type, value), key);
  }
  await link(
    'property_improvement_has_file',
    key,
    await put('file', {
      name: id + ' ' + a.RECORD_TYPE,
      original_url: href(req),
    }),
  );
}
