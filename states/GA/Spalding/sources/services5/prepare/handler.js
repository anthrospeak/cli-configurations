const url = 'https://services5.arcgis.com/IBG8fFojdkoiHAvQ/arcgis/rest/services/Parcels_Public_View/FeatureServer/1/query';
const query = id => ({
  where: ["PARCEL_ID='" + id + "'"], outFields: ['*'], outSR: ['4326'],
  returnGeometry: ['true'], f: ['json'],
});
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)\d{3}[A-Z ]?\d{5}(?:[A-Z]{1,2}|[A-Z]?\d{2})?$/.test(id);
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => text(v).toUpperCase();
function line(value) {
  // The parcel layer alternates between long and short suffixes.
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
    throw Error('Missing or ambiguous Spalding parcel address');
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
    county_name: 'Spalding',
  };
}

function point(longitude, latitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude < 33.1782 || latitude > 33.3549 || longitude < -84.5096 || longitude > -84.0888)
    throw Error('Invalid Spalding parcel coordinate');
  return { latitude, longitude };
}
function parcel(data, id) {
  const feature = data.features?.[0], a = feature?.attributes;
  if (!valid(id) || data.error || data.exceededTransferLimit ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(data.features) || data.features.length !== 1 ||
      a?.PARCEL_ID !== id || typeof a.ADDRESS !== 'string' ||
      a.qpublic_link !== 'https://qpublic.schneidercorp.com/Application.aspx?AppID=766&LayerID=11802&PageTypeID=4&KeyValue=' + encodeURIComponent(id))
    throw Error('Missing or inconsistent Spalding parcel');
  const site = address(a.ADDRESS);
  // Coordinates are printed in the parcel response. Do not follow external links.
  const map = /^https:\/\/maps\.google\.com\/\?q=(\d+\.\d+),(-\d+\.\d+)$/.exec(a.googlemaps_link);
  if (!map) throw Error('Missing parcel map coordinates');
  const center = point(Number(map[2]), Number(map[1]));
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) throw Error('Missing parcel polygon');
  const polygons = rings.map(ring => {
    if (!Array.isArray(ring) || ring.length < 4 ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
        ring.some(v => !Array.isArray(v) || v.length !== 2))
      throw Error('Invalid parcel boundary');
    const polygon = ring.map(([x, y]) => point(x, y));
    const signed = ring.slice(1).reduce((sum, [x, y], i) =>
      sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (signed <= 0) throw Error('Interior or degenerate ring');
    return polygon;
  });
  const vertices = polygons.flat();
  for (const key of ['longitude', 'latitude']) {
    const values = vertices.map(v => v[key]);
    if (center[key] < Math.min(...values) || center[key] > Math.max(...values))
      throw Error('Conflicting parcel map coordinates');
  }
  return { site, center, polygons, pin: a.PARCEL_ID };
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only a Spalding parcel_id string');
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) });
  if (response.status !== 200) throw Error('Spalding GIS HTTP ' + response.status);
  parcel(response.json(), id);
  await tools.capture.save('parcel', response);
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
