// City of Norman GIS, Cleveland County Ownership October 2023, ArcGIS item 43d7c30dee0e4ebe86979309b2a06e34.
const url =
  'https://services.arcgis.com/rt1leD4Hj3sLGHNL/arcgis/rest/services/Cleveland_County_Ownership_October_2023/FeatureServer/28/query';
const valid = (id) => typeof id === 'string' && /^R(?!0000000)\d{7}$/.test(id);
const query = (id) => ({
  where: ["ACCOUNT='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function select(data, id) {
  const a = data?.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.ACCOUNT !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    clean(a.ACCOUNT_DELETED_DATE)
  )
    throw Error('Missing, duplicate or conflicting real estate account');
  const site = address(a.LOCATIONADDRESS, a.LOCATIONCITY, a.LOCATIONZIP, a.UNIT);
  if (
    site.street_number !== clean(a.HOUSE_NUM) ||
    site.street_name !== clean(a.STREET_NAME) ||
    clean(site.street_pre_directional_text) !== clean(a.DIRECTION) ||
    clean(site.street_suffix_type) !== clean(a.STREET_SUFFIX)
  )
    throw Error('Situs components conflict');
  return { a, site };
}
function sold(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value);
  if (!m) throw Error('Missing last sale date');
  const date = m[3] + '-' + m[1] + '-' + m[2];
  if (date < '1900-01-02' || date > '2023-10-31' || new Date(date).toISOString().slice(0, 10) !== date)
    throw Error('Invalid last sale date');
  return date;
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|NO NAME|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT FOUND|NO STREET NAME|NONAME|NOT AVAILABLE|NOT APPLICABLE|UNADDRESSED|UNLOCATED|UNDEFINED|UNDETERMINED|MISSING|VACANT|NULL|NONE|NA|N A|UNK|TBA|TBD|PENDING|VARIOUS|MULTIPLE|TEST|X+)\b/;
const direction = (v) => /^(N|S|W|E|NE|NW|SE|SW)$/.test(v);
const suffixes =
  'Ave Blvd Cir Ct Cv Dr Expy Hwy Ln Loop Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Path Pike Pass Bnd Park Vw Vis Mnr'.split(
    ' ',
  );
function address(raw, place, postal, unit = '', state = 'OK', site = true) {
  let line = clean(raw).replace(/\./g, ''),
    city = clean(place),
    zip = clean(postal);
  const u = /,? (?:APT |UNIT |STE |SUITE |#) *#?([A-Z0-9-]+)$/.exec(line);
  if (u) line = line.slice(0, u.index);
  const given = clean(unit);
  unit = given.replace(/^(?:APT |UNIT |STE |SUITE |#) *#?/, '');
  if (given && (!unit || /^(?:APT|UNIT|STE|SUITE)$/.test(unit))) throw Error('Missing unit number');
  if (unit && u && u[1] !== unit) throw Error('Conflicting units');
  unit = unit || u?.[1] || null;
  const words = line.split(' '),
    number = words.shift();
  const pre = direction(words[0]) ? words.shift() : null,
    post = direction(words.at(-1)) ? words.pop() : null;
  const suffix = suffixes.find((x) => x.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    placeholder.test(line) ||
    words.some(direction) ||
    /\b(?:PO BOX|P O BOX|BOX|BLDG|UNIT|APT|STE|SUITE|LOT|AND|OR|ADDRESS)\b/.test(name) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit))) ||
    (city && (!/^[A-Z][A-Z '-]+$/.test(city) || placeholder.test(city))) ||
    (zip && (!/^\d{5}(-\d{4})?$/.test(zip) || /^00000/.test(zip) || (site && !/^7[34]/.test(zip)))) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw Error('Missing or ambiguous address');
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Cleveland' : undefined,
  };
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    { request, name } = captures[0];
  const data = JSON.parse(await readCapture('parcel')),
    id = data.features?.[0]?.attributes?.ACCOUNT;
  const { a, site } = select(data, id),
    q = request.multiValueQueryString,
    expected = query(id);
  if (
    captures.length !== 1 ||
    name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    input.captures.sourceUrl !==
      url + '?where=ACCOUNT%3D%27' + id + '%27&outFields=*&returnGeometry=true&outSR=4326&f=json'
  )
    throw Error('Conflicting ownership request');
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  async function emit(type, body, key = type) {
    await writeJson(key, body);
    await link(type + '_has_source_http_request', key, 'source_http_request');
    return key;
  }
  const legal = a.LEGALDESCRIPTION?.trim() || null;
  const vacant = clean(a.VACANT_LAND) === '-1',
    built = Number(a.BUILDINGS) > 0;
  if (built && vacant) throw Error('Conflicting building and vacancy flags');
  const usage = ['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.ACCOUNT_TYPE)
    ? a.ACCOUNT_TYPE
    : undefined;
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: usage,
    build_status: built ? 'Improved' : vacant ? 'VacantLand' : undefined,
    subdivision: a.SUBDIVISION_DESCRIPTION?.trim() || undefined,
  });
  await link('property_has_address', 'property', await emit('normalized_address', site));
  await link(
    'property_has_file',
    'property',
    await emit('file', {
      name: 'Cleveland County Ownership October 2023 ' + id,
      original_url: input.captures.sourceUrl.replace('*', '%2A'),
    }),
  );
  const plss = /^(\d{1,2})[- ]+(\d{1,2}[NS]?)[- ]+(\d{1,2}[WE])\b/.exec(legal || '');
  const plat = /\b(?:LT|LOT)\s+(\w+)\s+(?:BLK|BLOCK)\s+(\w+)\b/.exec(legal || '');
  const blocks = [...(legal || '').matchAll(/\b(?:BLK|BLOCK)\s+([A-Z0-9]+)\b(?![-,&]|\s+AND\b)/g)];
  const location = {
    section: plss?.[1] || null,
    township: plss?.[2] || null,
    range: plss?.[3] || null,
    lot: plat?.[1] || null,
    block: blocks.length === 1 ? blocks[0][1] : null,
  };
  if (a.Point_X != null || a.Point_Y != null) {
    if (
      !Number.isFinite(a.Point_X) ||
      !Number.isFinite(a.Point_Y) ||
      a.Point_X <= -98 ||
      a.Point_X >= -96.9 ||
      a.Point_Y <= 34.8 ||
      a.Point_Y >= 35.6
    )
      throw Error('Invalid parcel point');
    location.longitude = a.Point_X;
    location.latitude = a.Point_Y;
  }
  if (Object.values(location).some(Boolean))
    await link('property_has_location', 'property', await emit('location', location));
  if (clean(a.LAST_SALE_DATE))
    await link(
      'property_has_sales_history',
      'property',
      await emit('sales_history', { ownership_transfer_date: sold(a.LAST_SALE_DATE) }),
    );
  if (!clean(a.LAST_SALE_DATE)) throw Error('No reported sale');
  await link('sales_history_has_file', 'sales_history', 'file');
}
