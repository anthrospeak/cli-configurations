const url = 'https://kcgis.kentoncountyky.gov:6443/arcgis/rest/services/PVAWebMap2/MapServer/15/query';
const fields = [
  'PIDN,ADDRESS,STREET_NUM,STREET,STREET_SUFFIX,CITY_TEXT,PARCEL_ZIP',
  'LANDUSE_TEXT,CLASS_TEXT,LEGAL1,LEGAL2,LEGAL3,LEGAL4,Sub_Text,SUB_LOT,GIS_SQFT,GIS_ACRE',
  'YR_BUILT,LV_SQFT,BLDG_SQFT,Structure,Foundation,BasementType,BasementFinish,HeatType,HeatSource,Cooling',
  'TAX_YEAR,LANDVALUE,BLDGVALUE,TOTALASSES,EXMPT_AMT,TAXABLEVAL',
  'RECD_DATE,Sale_Year,Sale_Month,Sale_Day,SALE_TEXT,DEED',
].join(',');
const valid = (id) => typeof id === 'string' && /^\d{3}-\d{2}-\d{2}-\d{3}\.\d{2}$/.test(id);
const query = (id) => ({
  where: ["PIDN='" + id + "'"],
  outFields: [fields],
  resultRecordCount: ['2'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});

const condition = /^PIDN='(\d{3}-\d{2}-\d{2}-\d{3}\.\d{2})'$/;
const expectedQuery = query;
const captureName = 'parcel';
const parse = JSON.parse;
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
  if (a.PIDN !== id) return ctx.reject('PIDN_MISMATCH');
  const textFields = [
    'CITY_TEXT',
    'PARCEL_ZIP',
    'STREET_NUM',
    'STREET',
    'STREET_SUFFIX',
    'LEGAL1',
    'LEGAL2',
    'LEGAL3',
    'LEGAL4',
    'Sub_Text',
    'SUB_LOT',
    'CLASS_TEXT',
    'LANDUSE_TEXT',
  ];
  if (textFields.some((k) => a[k] != null && typeof a[k] !== 'string'))
    return ctx.reject('INVALID_PARCEL_TEXT');
  const city = clean(a.CITY_TEXT);
  const address = siteAddress(
    a.ADDRESS,
    /^UNINCORPORATED( KENTON COUNTY)?$/.test(city) ? '' : city,
    clean(a.PARCEL_ZIP),
  );
  if (!address) return ctx.reject('INVALID_SITUS');
  const { base, site } = address;
  const components = [a.STREET_NUM, a.STREET, a.STREET_SUFFIX].map(clean).filter(Boolean).join(' ');
  if (components !== base) return ctx.reject('CONFLICTING_STREET');
  const use = clean(a.LANDUSE_TEXT);
  const types = {
    'SINGLE FAMILY': 'SingleFamily',
    CONDOMINIUM: 'Condominium',
    DUPLEX: 'Duplex',
    TOWNHOUSE: 'Townhouse',
    APARTMENT: 'Apartment',
    'MOBILE HOME': 'MobileHome',
    'VACANT LAND': 'VacantLand',
  };
  const propertyType = Object.hasOwn(types, use) ? types[use] : a.BLDG_SQFT > 0 ? 'Building' : null;
  if (!propertyType) return ctx.reject('UNSUPPORTED_PROPERTY_TYPE');
  const legal = ['LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4'].filter((k) => a[k]?.trim());
  const property = {
    parcel_identifier: id,
    property_type: propertyType,
    property_legal_description_text: legal.map((k) => a[k].trim()).join(' ') || null,
  };
  if (['Residential', 'Agricultural', 'Industrial', 'Commercial'].includes(a.CLASS_TEXT))
    property.property_usage_type = a.CLASS_TEXT;
  if (a.Sub_Text?.trim()) property.subdivision = a.Sub_Text.trim();
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (
      !Number.isInteger(a.YR_BUILT) ||
      a.YR_BUILT < 1600 ||
      a.YR_BUILT > new Date().getUTCFullYear() + 1
    )
      return ctx.reject('INVALID_YEAR_BUILT');
    property.property_structure_built_year = a.YR_BUILT;
  }
  for (const [k, field] of [
    ['LV_SQFT', 'livable_floor_area'],
    ['BLDG_SQFT', 'total_area'],
  ]) {
    if (a[k] == null || a[k] === 0) continue;
    if (!Number.isSafeInteger(a[k]) || a[k] < 10) return ctx.reject('INVALID_AREA');
    property[field] = String(a[k]);
  }
  if (a.BLDG_SQFT > 0 && a.LV_SQFT > a.BLDG_SQFT) return ctx.reject('CONFLICTING_AREA');
  const lotNumber = a.SUB_LOT?.trim();
  trace('PIDN', 'property', 'parcel_identifier');
  if (Object.hasOwn(types, use)) trace('LANDUSE_TEXT', 'property', 'property_type');
  else if (a.BLDG_SQFT > 0) trace('BLDG_SQFT', 'property', 'property_type');
  for (const k of legal) trace(k, 'property', 'property_legal_description_text');
  for (const [key, field] of [
    ['CLASS_TEXT', 'property_usage_type'],
    ['Sub_Text', 'subdivision'],
    ['YR_BUILT', 'property_structure_built_year'],
    ['LV_SQFT', 'livable_floor_area'],
    ['BLDG_SQFT', 'total_area'],
  ])
    if (property[field]) trace(key, 'property', field);
  addressTrace(site);
  if (site.city_name) trace('CITY_TEXT', 'normalized_address', 'city_name');
  for (const k of ['postal_code', 'plus_four_postal_code'])
    if (site[k]) trace('PARCEL_ZIP', 'normalized_address', k);
  if (lotNumber) trace('SUB_LOT', 'location', 'lot');
  async function writeParcel() {
    await start();
    await entity('property', property);
    await link('property_has_address', 'property', await entity('normalized_address', site));
    if (lotNumber)
      await link(
        'property_has_location',
        'property',
        await entity('location', {
          lot: lotNumber,
          township: null,
          range: null,
          section: null,
          block: null,
        }),
      );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name: 'Kenton County PVA parcel', original_url: href, file_format: null }),
    );
  }
  if (typeof a.TAX_YEAR !== 'string' || !/^20\d\d$/.test(a.TAX_YEAR))
    return ctx.reject('INVALID_TAX_YEAR');
  const amounts = {
    LANDVALUE: 'property_land_amount',
    BLDGVALUE: 'property_building_amount',
    TOTALASSES: 'property_assessed_value_amount',
    EXMPT_AMT: 'property_exemption_amount',
    TAXABLEVAL: 'property_taxable_value_amount',
  };
  if (Object.keys(amounts).some((k) => a[k] != null && (!Number.isSafeInteger(a[k]) || a[k] < 0)))
    return ctx.reject('INVALID_ASSESSMENT');
  if (a.TOTALASSES == null) return ctx.reject('MISSING_ASSESSMENT');
  if (a.LANDVALUE != null && a.BLDGVALUE != null && a.LANDVALUE + a.BLDGVALUE !== a.TOTALASSES)
    return ctx.reject('CONFLICTING_ASSESSMENT');
  if (
    a.TAXABLEVAL != null &&
    a.EXMPT_AMT != null &&
    Math.max(0, a.TOTALASSES - a.EXMPT_AMT) !== a.TAXABLEVAL
  )
    return ctx.reject('CONFLICTING_TAXABLE_VALUE');
  const tax = {
    tax_year: Number(a.TAX_YEAR),
    monthly_tax_amount: null,
    property_building_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  trace('TAX_YEAR', 'tax', 'tax_year');
  for (const [k, field] of Object.entries(amounts))
    if (a[k] != null) {
      tax[field] = a[k];
      trace(k, 'tax', field);
    }
  await writeParcel();
  await link('property_has_tax', 'property', await entity('tax', tax));
  await link('tax_has_file', 'tax', 'file');
}
