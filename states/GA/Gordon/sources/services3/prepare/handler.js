// Both records are addressed directly by the same padded county PIN.
// Do not spatially assign a nearby point or choose among multiple addresses.
const base =
  'https://services3.arcgis.com/VVvJP2fdheq4kcpy/arcgis/rest/services/OpenGov/FeatureServer/';
const sources = { parcel: [3, 'PIN'], site: [1, 'CNTY_PIN'] };
// Project the two public records at the server, excluding GIS edit tracking.
const fields = {
  parcel: 'OBJECTID,PIN,Calc_Acres,DIGCLASS,City,Shape__Area,Shape__Length',
  site: [
    'OBJECTID,X,Y,COMMUNITY,STREET,HOUSE_NO,EXTENSION,ADDRESS,LANDMARK',
    'REALKEY,CNTY_PIN,OWN_TYPE,Parcel_Num,City_St_Zip,CITY_CD,Alias1,Alias2',
    'Pre_Type,PREFIX,Quadrant,Type,NAME,City,State,Zip',
  ].join(','),
};
const valid = (id) =>
  typeof id === 'string' &&
  /^[A-Z0-9]{3,6} +[A-Z0-9]{3,9}$/.test(id) &&
  !/^0+ 0+$/.test(id.replace(/ +/g, ' '));
function request(name, id) {
  const [layer, field] = sources[name];
  return {
    url: base + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: [fields[name]],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  };
}
function extract(data, name, id) {
  const f = data.features?.[0],
    a = f?.attributes,
    expected = fields[name].split(',');
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    !f.geometry ||
    a?.[sources[name][1]]?.trim() !== id ||
    Object.keys(a).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(a, key)) ||
    !Array.isArray(data.fields) ||
    data.fields.some(({ name }) => !expected.includes(name)) ||
    !Number.isSafeInteger(a.OBJECTID)
  )
    throw Error('Expected a unique Gordon ' + name + ' for this PIN');
  return f;
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
function siteAddress(a, id) {
  const number = String(a.HOUSE_NO) + clean(a.EXTENSION);
  const pre = clean(a.PREFIX),
    name = clean(a.STREET),
    suffix = clean(a.Type),
    post = clean(a.Quadrant);
  const locality = /^([A-Z '-]+) GA (\d{5})$/.exec(clean(a.City_St_Zip));
  const city = locality?.[1] || clean(a.City),
    zip = locality?.[2] || clean(a.Zip);
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/;
  // The postal line and COMMUNITY spell Sugar Valley correctly. The ancillary City field spells it Suger Valley.
  const cityTypo =
    city === 'SUGAR VALLEY' &&
    clean(a.COMMUNITY) === city &&
    clean(a.City) === 'SUGER VALLEY' &&
    zip === '30746';
  if (
    clean(a.Parcel_Num) !== id.replace(/ +/, '-') ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    clean(a.Pre_Type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^(RD|ST|DR|LN|AVE|CIR|CT|BLVD|HWY|TRL|WAY|PL|TER|PKWY|LOOP|TRCE|RUN|PASS|CV|PT|SQ|WALK|PATH|RDG|XING)$/.test(
      suffix,
    ) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|MISSING|NOT ASSIGNED|NO NAME|UNDEFINED|TBD|NULL|NONE|TEST|VACANT|MULTIPLE|VARIOUS|ADDRESS|PO BOX|UNIT|APT|SUITE|LOT|BLDG|UNK|NA|X+)\b/.test(
      name + ' ' + city,
    ) ||
    clean(a.ADDRESS) !==
      [number, pre, name, suffix, post].filter(Boolean).join(' ') ||
    (clean(a.City_St_Zip) && !locality) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^30[17]\d\d$/.test(zip) ||
    (!locality && clean(a.State) !== 'GA') ||
    (clean(a.State) && clean(a.State) !== 'GA') ||
    (clean(a.City) && clean(a.City) !== city && !cityTypo) ||
    (clean(a.Zip) && clean(a.Zip) !== zip)
  )
    throw Error('Ambiguous or missing Gordon situs');
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: null,
    route_number: null,
    city_name: city,
    state_code: 'GA',
    county_name: 'Gordon',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
  };
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id with the Gordon PIN');
  for (const name of Object.keys(sources)) {
    const response = await tools.http.request(request(name, id));
    if (response.status !== 200)
      throw Error('Gordon GIS HTTP ' + response.status);
    const f = extract(response.json(), name, id);
    if (name === 'site') siteAddress(f.attributes, id);
    await tools.capture.save(name, response);
  }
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
