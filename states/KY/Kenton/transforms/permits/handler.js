// LINK-GIS Development Tracker publishes final permits, not applications.
// FID locates a feature in the current layer. It is not a permit number.
const url =
  'https://services2.arcgis.com/90vxQoG8CT8O1MXs/arcgis/rest/services/DevTracking_Permits_KC_Processing/FeatureServer/0/query';
const fields = 'FID,PERMIT_DAT,PERMIT_TYP,PIDN,ADDRESS,MUNICIPALI,COUNTY';
const query = (where) => ({
  where: [where],
  outFields: [fields],
  returnGeometry: ['false'],
  f: ['json'],
});
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms % 86400000 || ms > 253402214400000) return null;
  return new Date(ms).toISOString().slice(0, 10);
}
function parse(raw) {
  // Preserve the ArcGIS integer token as an opaque decimal string.
  return JSON.parse(raw.replace(/("FID"\s*:\s*)([1-9]\d*)(?=\s*[,}])/g, '$1"$2"'));
}
const valid = (id) => typeof id === 'string' && /^\d{3}-\d{2}-\d{2}-\d{3}\.\d{2}$/.test(id);

const condition = /^FID=([1-9]\d*)$/;
const expectedQuery = (id) => query('FID=' + id);
const captureName = 'final';
const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '');
function siteAddress(raw, city, zip) {
  const line = clean(raw);
  const invalid =
    /\b(?:UNKNOWN|UNASSIGNED|NONE|MISSING|NULL|VACANT|VARIOUS|TBD|TBA|REDACTED|NOT AVAILABLE|NO ADDRESS|PO BOX|UNNAMED|UNAVAILABLE|UNDETERMINED|MULTIPLE|NOT ASSIGNED|UNDEFINED|TEST)\b/;
  if (typeof raw !== 'string' || /[\r\n]/.test(raw.trim()) || invalid.test(line) || invalid.test(city))
    return null;
  const unit = /[, ]+ *(?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (unit && /^0+$/.test(unit[1])) return null;
  const base = unit ? line.slice(0, unit.index) : line;
  const tokens = base.split(' ');
  const number = tokens.shift();
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pike Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Trwy Ext Vis Vw Walk Way Xing'.split(
      ' ',
    );
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (!suffix) return null;
  tokens.pop();
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const name = tokens.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|LOT|BLDG|TRLR|SPACE|BOX)\b/.test(name)
  )
    return null;
  const postal = /^(410\d\d)(?:-?(\d{4}))?$/.exec(zip);
  if (zip && !postal) return null;
  if (city && !/^[A-Z][A-Z '-]+$/.test(city)) return null;
  return {
    base,
    site: {
      street_number: number,
      street_name: name,
      street_suffix_type: suffix,
      street_pre_directional_text: pre,
      street_post_directional_text: post,
      route_number: null,
      unit_identifier: unit?.[1] ?? null,
      city_name: city || null,
      county_name: 'Kenton',
      state_code: 'KY',
      country_code: 'US',
      postal_code: postal?.[1] ?? null,
      plus_four_postal_code: postal?.[2] && postal[2] !== '0000' ? postal[2] : null,
    },
  };
}

export async function handler(ctx) {
  const manifest = ctx.input?.captures;
  const captures = manifest?.captures;
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== captureName)
    return ctx.reject('EXPECTED_SINGLE_CAPTURE');
  const c = captures[0],
    request = c.request,
    q = request?.multiValueQueryString;
  const doc = ctx.input.capture_documents?.[captureName];
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const where = q?.where?.[0];
  const id = typeof where === 'string' ? condition.exec(where)?.[1] : null;
  if (
    !id ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).some((k) => !['url', 'method', 'multiValueQueryString'].includes(k))
  )
    return ctx.reject('INVALID_SOURCE_REQUEST');
  const expected = expectedQuery(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return ctx.reject('QUERY_MISMATCH');
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&');
  if (manifest.sourceUrl !== href.replaceAll('%20', '+')) return ctx.reject('SOURCE_URL_MISMATCH');
  if (manifest.request_identifier != null && manifest.request_identifier !== id)
    return ctx.reject('REQUEST_ID_MISMATCH');
  let data;
  const raw = await ctx.readCapture(captureName);
  try {
    data = parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SERVICE_UNAVAILABLE');
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return ctx.reject('EXPECTED_ONE_COMPLETE_FEATURE');
  const feature = data.features[0],
    a = feature?.attributes;
  const keys = fields.split(',');
  if (
    !Array.isArray(data.fields) ||
    data.fields.length !== keys.length ||
    data.fields.some((field, i) => field?.name !== keys[i])
  )
    return ctx.reject('FIELD_METADATA_MISMATCH');
  if (
    !a ||
    Array.isArray(a) ||
    Object.keys(a).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(a, k))
  )
    return ctx.reject('INVALID_FEATURE_FIELDS');
  if (!valid(a.PIDN) || (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== a.PIDN))
    return ctx.reject('INVALID_PIDN');
  const trace = (k, entity, field) =>
    ctx.map(captureName, ['features', 0, 'attributes', k], { entity, field });
  function addressTrace(site) {
    for (const k of [
      'street_number',
      'street_name',
      'street_suffix_type',
      'street_pre_directional_text',
      'street_post_directional_text',
      'unit_identifier',
    ])
      if (site[k]) trace('ADDRESS', 'normalized_address', k);
  }
  const req = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(name, obj) {
    await ctx.writeJson(name, obj);
    await link(name + '_has_source_http_request', name, req);
    return name;
  }
  async function start() {
    await ctx.writeJson(req, request);
    await link('source_http_request_has_source_document', req, doc);
  }
  if (manifest.request_identifier !== id || a.FID !== id || a.COUNTY !== 'Kenton')
    return ctx.reject('PERMIT_ID_OR_COUNTY_MISMATCH');
  const date = day(a.PERMIT_DAT);
  if (!date) return ctx.reject('INVALID_FINAL_DATE');
  const address = siteAddress(a.ADDRESS, '', '');
  if (!address) return ctx.reject('INVALID_PERMIT_SITUS');
  const { site } = address;
  // MUNICIPALI is a jurisdiction, not the postal city. No ZIP is provided.
  if (a.MUNICIPALI != null && typeof a.MUNICIPALI !== 'string')
    return ctx.reject('INVALID_MUNICIPALITY');
  const municipality = clean(a.MUNICIPALI);
  if (municipality && !/^UNINCORPORATED( KENTON COUNTY)?$/.test(municipality)) {
    if (!/^[A-Z][A-Z '-]+$/.test(municipality) || /\b(?:NONE|NULL|UNKNOWN|TBD)\b/.test(municipality))
      return ctx.reject('INVALID_MUNICIPALITY');
    site.municipality_name = municipality;
    trace('MUNICIPALI', 'normalized_address', 'municipality_name');
  }
  const types = {
    RESIDENTIAL: 'ResidentialConstruction',
    'MULTI FAMILY': 'ResidentialConstruction',
    COMMERCIAL: 'CommercialConstruction',
    INSTITUTIONAL: 'GeneralBuilding',
  };
  const kind = clean(a.PERMIT_TYP).replace(/ - FINAL$/, '');
  if (!kind) return ctx.reject('MISSING_PERMIT_CATEGORY');
  // PDS identifies these as final permits (certificates of occupancy).
  const improvement = {
    permit_issue_date: date,
    improvement_type: types[kind] ?? null,
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  };
  addressTrace(site);
  trace('COUNTY', 'normalized_address', 'county_name');
  trace('PIDN', 'parcel', 'parcel_identifier');
  trace('PERMIT_DAT', 'property_improvement', 'permit_issue_date');
  if (improvement.improvement_type) trace('PERMIT_TYP', 'property_improvement', 'improvement_type');
  await start();
  await entity('property_improvement', improvement);
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: a.PIDN }),
    'property_improvement',
  );
  await link(
    'property_improvement_has_address',
    'property_improvement',
    await entity('normalized_address', site),
  );
}
