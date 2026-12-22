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
    /\b(?:REDACTED|NOT PROVIDED|UNDEFINED|NO STREET|NO SITE|NONAME|T B D|UNKNOWN|NOT SET|NO NUMBER|UNKNOWN ROAD|UNLISTED|NOT APPLICABLE|UNNAMED|P O BOX)\b/.test(name) ||
    /\b(?:RD|ST|DR|PL|AVE|LN|CT|WAY|CIR) \d+\b/.test(name) ||
    (unit && /^(?:\d+-\d+|[A-Z]-[A-Z]|.*-|.*--.*|VACANT|UNASSIGNED|MISSING|PENDING|MULTIPLE|TBA|ADDRESS|VARIOUS|UNAVAILABLE|TEST)$/.test(unit)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit && /^(?:0+|NONE|NA|UNKNOWN|TBD|NULL|UNK|X+)$/.test(unit))
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return { latitude, longitude };
}
function parcel(data, id) {
  const feature = data.features?.[0], a = feature?.attributes;
  if (!valid(id) || data.error || data.exceededTransferLimit ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(data.features) || data.features.length !== 1 ||
      a?.PARCEL_ID !== id || typeof a.ADDRESS !== 'string' ||
      a.qpublic_link !== 'https://qpublic.schneidercorp.com/Application.aspx?AppID=766&LayerID=11802&PageTypeID=4&KeyValue=' + encodeURIComponent(id))
    throw invalidSourceRecord;
  const site = address(a.ADDRESS);
  // Coordinates are printed in the parcel response. Do not follow external links.
  const map = /^https:\/\/maps\.google\.com\/\?q=(\d+\.\d+),(-\d+\.\d+)$/.exec(a.googlemaps_link);
  if (!map) throw Error('Missing parcel map coordinates');
  const center = point(Number(map[2]), Number(map[1]));
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  const polygons = rings.map(ring => {
    if (!Array.isArray(ring) || ring.length < 4 ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
        ring.some(v => !Array.isArray(v) || v.length !== 2))
      throw invalidSourceRecord;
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

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures;
  const request = captures[0]?.request, q = request?.multiValueQueryString;
  const id = /^PARCEL_ID='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (!valid(id) || captures.length !== 1 || captures[0].name !== 'parcel' ||
      request.url !== url || request.method !== 'GET' || request.body != null ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const { site, center, polygons, pin } = parcel(JSON.parse(ctx.readCaptureBytes('parcel').toString()), id);
  const doc = ctx.input.capture_documents?.parcel;
  if (!doc) throw Error('Missing embedded parcel');
  const req = 'source_http_request';
  const link = (type, from, to) => ctx.writeRelationship({
    type, from, to, name: [type, from, to].join('_'),
  });
  async function write(type, data, suffix = '') {
    const name = type + suffix;
    await ctx.writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  await ctx.writeJson(req, request);
  await link('source_http_request_has_source_document', req, doc);
  await write('property', {
    parcel_identifier: pin, property_type: 'LandParcel', property_legal_description_text: null,
  });
  await link('property_has_parcel', 'property', await write('parcel', { parcel_identifier: pin }));
  await link('property_has_address', 'property', await write('normalized_address', site));
  await link('property_has_location', 'property', await write('location', {
    ...center, lot: null, block: null, township: null, section: null, range: null,
  }));
  for (const [i, polygon] of polygons.entries())
    await link('parcel_has_geometry', 'parcel', await write('geometry', { polygon }, '_' + i));
  const href = url + '?' + Object.entries(q)
    .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A')).join('&');
  await link('property_has_file', 'property', await write('file', {
    name: 'Spalding County GA Parcels ' + pin, original_url: href, file_format: null,
  }));
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
