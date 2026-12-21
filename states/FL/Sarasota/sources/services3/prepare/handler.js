const url =
  'https://services3.arcgis.com/icrWMv7eBkctFu1f/arcgis/rest/services/ParcelProperty_Scpao/FeatureServer/0/query';
const fields =
  'ID,STATUS_CODE,NAME1,NAME_ADD2,NAME_ADD3,LOCN,LOCN_SUFFIX,LOCD,LOCS,LOCT,LOCD_SUFFIX,UNIT,LOCCITY,LOCSTATE,LOCZIP,FULLADDRESS,STCD,MUNICIPALITY,SECT,TWSP,RANG,BLOCK,LOT,ZONING,SALE_AMT,SALE_DATE,OR_BOOK,OR_PAGE,LEGALREFER,POOL,LIVING,BEDR,BATH,LIVUNITS,YRBL,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LSQFT,MeasuredAcreage';
const where = (id) => "ID='" + id + "'";
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const bad =
  /\b(?:UNKNOWN|NOT ASSIGNED|NOT AVAILABLE|UNASSIGNED|UNDETERMINED|NO STREET|NO PHYSICAL ADDRESS|NOT APPLICABLE|UNDEVELOPED|PLACEHOLDER|TBA|PENDING|WITHHELD|ADDRESS NOT|NOT PROVIDED|NA|UNAVAILABLE|TBD|VACANT|NO ADDRESS|NO SITUS|NO NAME|UNNAMED|REDACTED|CONFIDENTIAL|NULL|NONE|N\/A)\b/;
function parcelId(x) {
  check(
    typeof x === 'string' && /^(?!0{10})\d{10}$/.test(x),
    'Expected a ten-digit Sarasota parcel ID string',
  );
  return x;
}
function query(id) {
  return {
    where: [where(id)],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function feature(data) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1,
    'Expected one complete GIS feature',
  );
  const r = data.features[0].attributes;
  check(
    r && fields.split(',').every((k) => Object.hasOwn(r, k)),
    'Incomplete GIS fields',
  );
  return r;
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      /[A-Z]/.test(name) &&
      !bad.test(name) &&
      !/\b(?:P\.? ?O\.? BOX|POST OFFICE BOX|APT|UNIT|STE)\b|#/.test(name) &&
      !bad.test(city) &&
      /^[A-Z][A-Z '-]*$/.test(city),
    'Missing or invalid property address',
  );
  check(
    !unit ||
      (/^[A-Z0-9][A-Z0-9-]*$/.test(unit) &&
        !bad.test(unit) &&
        !/^0+$/.test(unit)),
    'Invalid unit',
  );
  check(
    [pre, post].every((x) => !x || /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)),
    'Ambiguous direction',
  );
  check(
    zip === null || /^34\d{3}$/.test(zip),
    'Missing or invalid physical ZIP',
  );
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    state_code: 'FL',
    county_name: 'Sarasota',
    postal_code: zip,
    plus_four_postal_code: null,
    country_code: 'US',
  };
}
function read(r) {
  const id = parcelId(r.ID);
  check(
    r.STATUS_CODE === 0 && r.LOCSTATE === 'FL',
    'Expected active Florida parcel',
  );
  const parts = [
    r.LOCN,
    r.LOCN_SUFFIX,
    r.LOCD,
    r.LOCS,
    r.LOCT,
    r.LOCD_SUFFIX,
    r.UNIT,
  ]
    .map(clean)
    .filter(Boolean);
  const full =
    parts.join(' ') +
    (clean(r.UNIT) ? ',' : '') +
    ' ' +
    clean(r.LOCCITY) +
    ' FL, ' +
    clean(r.LOCZIP);
  check(clean(r.FULLADDRESS) === full, 'Conflicting full situs address');
  const site = address(
    clean(r.LOCN) + clean(r.LOCN_SUFFIX),
    clean(r.LOCD),
    clean(r.LOCS),
    clean(r.LOCT),
    clean(r.LOCD_SUFFIX),
    clean(r.UNIT),
    clean(r.LOCCITY),
    clean(r.LOCZIP),
  );
  return { id, site };
}
async function acquireParcel({ input, params, tools }) {
  check(
    Object.keys(params ?? {}).length === 0 &&
      Object.keys(input ?? {}).join() === 'parcel_id',
    'Expected only parcel_id',
  );
  const id = parcelId(input.parcel_id);
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  });
  check(response.status === 200, 'Sarasota GIS HTTP ' + response.status);
  check(
    read(feature(response.json())).id === id,
    'Returned parcel does not match selector',
  );
  await tools.capture.save('record', response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
