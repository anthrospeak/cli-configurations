// Georgia Association of Regional Commissions, Jasper County Future Land Use
// Categories. The working map's separate spatial join can mix parcel numbers.
const url =
  'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/JasperCo_FDM_Online_2023_Working_WFL1/FeatureServer/5/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)(?:\d{3}|[A-Z]\d{2})[A-Z]?\d{3}[A-Z]?(?:\d{2,4})?[A-Z]?$/.test(
    id,
  );
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => text(v).toUpperCase();
function line(value) {
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    TRAIL: 'TRL',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    COVE: 'CV',
  };
  return upper(value).replace(
    /\b[A-Z]+(?=(?: [1-9]\d*[A-Z]?)?$)/,
    (end) => suffixes[end] || end,
  );
}
function address(value) {
  const words = line(value).split(' '),
    number = words.shift();
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    );
  const unit =
    /^(?:UNIT|APT|STE|SUITE)$/.test(words.at(-2)) &&
    /^[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
      ? words.splice(-2)[1]
      : /^#[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
        ? words.pop().slice(1)
        : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const type = suffixes.find((s) => upper(s) === words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit && /^(?:0+|NONE|NA|UNKNOWN|TBD|NULL|UNK|X+)$/.test(unit))
  )
    throw Error('Missing or ambiguous Jasper property address');
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Jasper',
  };
}

function query(id) {
  // Parcel numbers use a map prefix padded to seven characters.
  const pin = id.replace(/^([A-Z0-9]{3}[A-Z]?)/, (map) => map.padEnd(7, ' '));
  return {
    where: ["PARCEL_NO='" + pin + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
// Quote bare ID tokens before parsing. Skip whole strings so embedded text
// cannot masquerade as a key, and leave the original capture untouched.
function preserveIds(raw) {
  return raw.replace(
    /("(?:OBJECTID)"\s*:\s*)([1-9]\d*)(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
    (token, key, digits) => (key ? key + '"' + digits + '"' : token),
  );
}
const positiveId = (id) => typeof id === 'string' && /^0*[1-9]\d*$/.test(id);

function parcel(data, id) {
  const feature = data?.features?.[0],
    a = feature?.attributes;
  if (
    !valid(id) ||
    !data ||
    data.error ||
    data.exceededTransferLimit ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    typeof a?.PARCEL_NO !== 'string' ||
    query(id).where[0] !== "PARCEL_NO='" + a.PARCEL_NO + "'" ||
    !positiveId(a.OBJECTID) ||
    typeof a.HOUSE_NO !== 'string' ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(a.HOUSE_NO.trim()) ||
    typeof a.STREET_NAM !== 'string' ||
    !text(a.STREET_NAM) ||
    /^\d+\s/.test(text(a.STREET_NAM)) ||
    (a.LEGAL_DESC != null && typeof a.LEGAL_DESC !== 'string')
  )
    throw Error('Missing or conflicting Jasper parcel');
  const site = address(a.HOUSE_NO + ' ' + a.STREET_NAM);
  const legal = text(a.LEGAL_DESC);
  const units = [
    ...upper(legal).matchAll(/\b(?:UNIT|APT|SUITE)\s+#?([A-Z0-9-]+)\b/g),
  ];
  if (
    units.length &&
    (units.length !== 1 || units[0][1] !== site.unit_identifier)
  )
    throw Error('Ambiguous site unit');
  if (!Array.isArray(feature.geometry?.rings) || !feature.geometry.rings.length)
    throw Error('No parcel boundary');
  return { a, site, legal, rings: feature.geometry.rings };
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !valid(id) ||
    !keys.length ||
    keys.some(
      (k) =>
        !['parcel_id', 'request_identifier'].includes(k) || input[k] !== id,
    ) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Jasper parcel identifier as a string');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200)
    throw Error('Jasper GIS HTTP ' + response.status);
  parcel(JSON.parse(preserveIds(response.text())), id);
  await tools.capture.save('parcel', response);
}
