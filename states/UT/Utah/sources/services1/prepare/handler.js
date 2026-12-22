// UGRC SGID, Utah County LIR 2026 via Esri, item 69477c1143924bc9990cdb930b033fb5.
// https://gis.utah.gov/documentation/policy/license/ (CC BY 4.0).
const url =
  'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Utah_LIR/FeatureServer/0/query';
const fields = [
  'OBJECTID', 'COUNTY_NAME', 'COUNTY_ID', 'PARCEL_ID', 'PARCEL_ADD', 'PARCEL_CITY',
  'PARCEL_ACRES', 'PROP_CLASS', 'HOUSE_CNT', 'SUBDIV_NAME', 'BLDG_SQFT', 'FLOORS_CNT',
  'BUILT_YR', 'EFFBUILT_YR', 'CURRENT_ASOF', 'TOTAL_MKT_VALUE', 'LAND_MKT_VALUE',
];
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: [fields.join(',')],
  resultRecordCount: ['4'],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
const places = {
  "ALPINE": true,
  "AMERICAN FORK": true,
  "BENJAMIN": true,
  "CEDAR FORT": true,
  "CEDAR HILLS": true,
  "CEDAR VALLEY": true,
  "DRAPER": true,
  "EAGLE MOUNTAIN": true,
  "ELBERTA": true,
  "ELK RIDGE": true,
  "FAIRFIELD": true,
  "GENOLA": true,
  "GOSHEN": true,
  "HIGHLAND": true,
  "LAKE SHORE": true,
  "LEHI": true,
  "LINDON": true,
  "MAPLETON": true,
  "OREM": true,
  "PAYSON": true,
  "PLEASANT GROVE": true,
  "PROVO": true,
  "SALEM": true,
  "SANTAQUIN": true,
  "SARATOGA SPRINGS": true,
  "SPANISH FORK": true,
  "SPRING LAKE": true,
  "SPRINGVILLE": true,
  "SUNDANCE": true,
  "VINEYARD": true,
  "WOODLAND HILLS": true
};
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address');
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
    route_number:
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw Error('Unsupported Utah situs');
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, word => word[0]);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw Error('Conflicting site units');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw Error('Ambiguous site unit');

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Utah',
  };
}

function point(x, y) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x > -112.3 &&
    x < -111.0 &&
    y > 39.75 &&
    y < 40.65
  );
}
function unpack(data, id) {
  if (
    !valid(id) ||
    !data ||
    !Array.isArray(data.fields) ||
    data.fields.length !== fields.length ||
    !fields.every((k) => data.fields.some((field) => field?.name === k)) ||
    Object.keys(data.fieldAliases || {}).some((k) => !fields.includes(k)) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.features.length > 4 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('No complete Utah parcel');
  const first = data.features[0],
    a = first?.attributes;
  if (!a || !point(first.centroid?.x, first.centroid?.y))
    throw Error('Invalid parcel centroid');

  // A parcel may repeat for each polygon. All non-geometric attributes
  // must agree. Do not add the same valuation or acreage twice.
  const centers = new Set();
  const objectIds = new Set();
  for (const row of data.features) {
    const b = row?.attributes;
    if (
      !b ||
      Object.keys(b).length !== fields.length ||
      !fields.every((k) => Object.hasOwn(b, k)) ||
      !Number.isSafeInteger(b.OBJECTID) ||
      objectIds.has(b.OBJECTID) ||
      fields.some((k) => k !== 'OBJECTID' && b[k] !== a[k]) ||
      !point(row.centroid?.x, row.centroid?.y)
    )
      throw Error('Conflicting Utah parcel rows');
    objectIds.add(b.OBJECTID);
    centers.add(JSON.stringify([row.centroid.x, row.centroid.y]));
  }
  if (
    a.COUNTY_NAME !== 'Utah County' ||
    a.COUNTY_ID !== '25' ||
    a.PARCEL_ID !== id
  )
    throw Error('Wrong Utah parcel');
  const site = siteOf({ street: a.PARCEL_ADD, city: a.PARCEL_CITY });
  // UGRC publishes year-end tax rolls. Pin the specific Utah 2026 release
  // listed at https://gis.utah.gov/products/sgid/cadastre/parcels/ .
  // An arbitrary CURRENT_ASOF is not sufficient to date a new assessment.
  if (a.CURRENT_ASOF !== 1790748000000)
    throw Error('Unverified Utah LIR release');
  const values = a.TOTAL_MKT_VALUE == null && a.LAND_MKT_VALUE == null
    ? [] : [[2026, a.TOTAL_MKT_VALUE, a.LAND_MKT_VALUE]];
  const year = a.BUILT_YR,
    area = a.BLDG_SQFT,
    usage = a.PROP_CLASS,
    acres = a.PARCEL_ACRES,
    county = a.COUNTY_NAME;

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (
    ['Residential', 'Industrial', 'Commercial', 'Agricultural'].includes(usage)
  )
    property.property_usage_type = usage;
  if (year != null && year !== 0) {
    if (!Number.isInteger(year) || year < 1800 || year > 2026)
      throw Error('Invalid built year');
    property.property_structure_built_year = year;
  }
  if (Number.isSafeInteger(area) && area >= 10)
    property.total_area = String(area);

  if (a.EFFBUILT_YR != null && a.EFFBUILT_YR !== 0) {
    if (
      !Number.isInteger(a.EFFBUILT_YR) ||
      a.EFFBUILT_YR < 1800 ||
      a.EFFBUILT_YR > 2026
    )
      throw Error('Invalid effective year');
    property.property_effective_built_year = a.EFFBUILT_YR;
  }
  if (/^[1-9]\d{0,5}$/.test(a.HOUSE_CNT))
    property.number_of_units = Number(a.HOUSE_CNT);
  if (typeof a.SUBDIV_NAME === 'string' && clean(a.SUBDIV_NAME) && !invalid.test(clean(a.SUBDIV_NAME)))
    property.subdivision = a.SUBDIV_NAME.trim();

  for (const [, market, land] of values)
    if (
      !Number.isFinite(market) ||
      market < 0 ||
      (land != null && (!Number.isFinite(land) || land < 0 || land > market))
    )
      throw Error('Missing or conflicting valuation');
  // A polygon centroid is not a parcel centroid for a split parcel.
  const center = centers.size === 1 ? first.centroid : null;
  return {
    features: data.features,
    center,
    property,
    site,
    values,
    acres,
    county,
  };
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.[keys[0]];
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200) throw Error('UTAH_GIS_HTTP_FAILURE');
  unpack(response.json(), id);
  await tools.capture.save('parcel', response);
}
