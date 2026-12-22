// Catoosa County GIS and Planning & Zoning. February 2026 public view.
// Unincorporated parcel zoning describes districts, not actual building use.
const url = 'https://services5.arcgis.com/UWegEIVn0JwnAZjA/arcgis/rest/services/ZoningFeatureLayer_withDescriptions_Feb2026_view/FeatureServer/83/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?:\d{4}[A-Za-z0-9]|[A-Z]\d{4})\d{3}(?:[A-Za-z0-9]{1,3})?$/.test(id);
const query = id => ({
  where: ["Parcel_No='" + id + "'"],
  outFields: ['*'], outSR: ['4326'], returnGeometry: ['true'], f: ['json'],
});
function point(longitude, latitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < 34.76 || latitude > 35.01 || longitude < -85.28 || longitude > -84.97)
    throw invalidSourceRecord;
  return { latitude, longitude };
}
// The schema has no interior-ring member. Split one holed polygon into
// two simple polygons along a horizontal line crossing each boundary twice.
// Only the cut edges are new, and each of those occurs in both directions.
function splitBoundary(outer, hole) {
  const ys = hole.map(p => p.latitude);
  const y = (Math.max(...ys) + Math.min(...ys)) / 2;
  function halves(ring) {
    const edges = [];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      if (a.latitude === y) throw invalidSourceRecord;
      if ((a.latitude > y) !== (b.latitude > y)) {
        const x = a.longitude + (b.longitude - a.longitude) *
          (y - a.latitude) / (b.latitude - a.latitude);
        edges.push({ i, p: point(x, y) });
      }
    }
    if (edges.length !== 2) throw Error('Complex interior ring');
    const [a, b] = edges;
    const first = [a.p, ...ring.slice(a.i, b.i), b.p];
    const second = [b.p, ...ring.slice(b.i, -1), ...ring.slice(0, a.i), a.p];
    return first[1].latitude > y ? [first, second] : [second, first];
  }
  const boundary = halves(outer), excluded = halves(hole);
  return boundary.map((arc, i) => {
    const inner = excluded[i];
    const dx = arc.at(-1).longitude - arc[0].longitude;
    const start = (inner[0].longitude - arc[0].longitude) / dx;
    const end = (inner.at(-1).longitude - arc[0].longitude) / dx;
    if (!(0 < end && end < start && start < 1)) throw Error('Uncontained interior');
    return [...arc, ...inner, arc[0]];
  });
}

function parcel(data, id) {
  const feature = data.features?.[0], a = feature?.attributes;
  if (!valid(id) || data.error || data.exceededTransferLimit ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      data.geometryProperties?.units !== 'esriFeet' ||
      data.geometryProperties.shapeAreaFieldName !== 'Shape__Area' ||
      !Array.isArray(data.features) || data.features.length !== 1 ||
      a?.Parcel_No !== id || !Number.isSafeInteger(a.FID) || a.FID < 1)
    throw invalidSourceRecord;
  const domain = field => data.fields.find(f => f.name === field)?.domain?.codedValues;
  const zone = domain('zoningcode')?.find(x => x.code === a.zoningcode);
  const description = domain('descriptio')?.find(x => x.code === a.descriptio);
  if (!zone || !description || description.name !== zone.code + ' ' + description.code)
    throw Error('Missing or conflicting zoning district');
  const site = situs(a.house_no, a.street_nam);
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  let area = 0;
  const shells = [], holes = [];
  rings.forEach(ring => {
    if (!Array.isArray(ring) || ring.length < 4 ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
        ring.some(v => !Array.isArray(v) || v.length !== 2))
      throw invalidSourceRecord;
    const polygon = ring.map(([x, y]) => point(x, y));
    const signed = ring.slice(1).reduce((sum, [x, y], i) =>
      sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (!signed) throw Error('Degenerate ring');
    // Check the published square feet against the local projection of the returned boundary.
    area += signed / 2 * 111195 ** 2 * Math.cos(ring[0][1] * Math.PI / 180) / 0.3048 ** 2;
    (signed > 0 ? shells : holes).push(polygon);
  });
  if (!shells.length || (holes.length && (shells.length !== 1 || holes.length !== 1)))
    throw Error('Unsupported interior ring arrangement');
  const polygons = holes.length ? splitBoundary(shells[0], holes[0]) : shells;
  const sqft = a.Shape__Area;
  if (!Number.isFinite(sqft) || sqft < 1 || !Number.isFinite(area) || Math.abs(area / sqft - 1) > 0.02)
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id, property_type: 'LandParcel',
    property_legal_description_text: null, zoning: zone.code,
  };
  return { site, property, polygons, pin: id, size: sqft / 43560 };
}

function situs(number, street) {
  if (!Number.isSafeInteger(number) || number < 1 || number > 99998 ||
      typeof street !== 'string' || !street.trim() || street.trim().length >= 25)
    throw invalidSourceRecord;
  const words = street.trim().toUpperCase().replace(/\s+/g, ' ').split(' ');
  const direction = {
    NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
    N: 'N', S: 'S', E: 'E', W: 'W', NE: 'NE', NW: 'NW', SE: 'SE', SW: 'SW',
  };
  const suffixes = {
    DRIVE: 'Dr', ROAD: 'Rd', LANE: 'Ln', STREET: 'St', CIRCLE: 'Cir',
    COURT: 'Ct', WAY: 'Way', AVENUE: 'Ave', PARKWAY: 'Pkwy', BOULEVARD: 'Blvd',
    PLACE: 'Pl', TRAIL: 'Trl', TERRACE: 'Ter', LOOP: 'Loop', RUN: 'Run',
    CROSSING: 'Xing', PATH: 'Path', TRACE: 'Trce', RIDGE: 'Rdg', COVE: 'Cv',
    POINT: 'Pt', HILL: 'Hl', PASS: 'Pass', WALK: 'Walk', BEND: 'Bnd',
  };
  const post = words.length > 2 && direction[words.at(-1)] ? direction[words.pop()] : null;
  const type = suffixes[words.at(-1)] ||
    Object.values(suffixes).find(s => s.toUpperCase() === words.at(-1));
  if (type) words.pop();
  const pre = words.length > 1 && direction[words[0]] ? direction[words.shift()] : null;
  const name = words.join(' ');
  const route = /^(?:(?:GA|US|GEORGIA) )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name);
  if ((!type && !route) || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|UNIT|STE|SUITE|BLDG|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+|REDACTED|NOT PROVIDED|UNDEFINED|NO STREET|NONAME|T B D|NOT SET|NO NUMBER|UNLISTED|NOT APPLICABLE|AND|OR)\b/.test(name) ||
      (!route && /\b\d+\b/.test(name)))
    throw invalidSourceRecord;
  return {
    street_number: String(number), street_name: name,
    street_suffix_type: type || null, street_pre_directional_text: pre,
    street_post_directional_text: post, unit_identifier: null,
    route_number: route?.[1] || null, city_name: null, county_name: 'Catoosa',
    state_code: 'GA', country_code: 'US', postal_code: null, plus_four_postal_code: null,
  };
}

// A representative interior location on the parcel, not a rooftop geocode.
// Intersect the polygon at mid-latitude and use the widest inside interval.
function interior(polygon) {
  const ys = polygon.map(p => p.latitude);
  const latitude = (Math.min(...ys) + Math.max(...ys)) / 2;
  const xs = [];
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1], b = polygon[i];
    if ((a.latitude > latitude) !== (b.latitude > latitude))
      xs.push(a.longitude + (b.longitude - a.longitude) *
        (latitude - a.latitude) / (b.latitude - a.latitude));
  }
  xs.sort((a, b) => a - b);
  if (!xs.length || xs.length % 2) throw Error('Invalid boundary intersections');
  let width = 0, longitude;
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      longitude = (xs[i] + xs[i + 1]) / 2;
    }
  }
  return point(longitude, latitude);
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures;
  const request = captures[0]?.request, q = request?.multiValueQueryString;
  const id = /^Parcel_No='([A-Za-z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id);
  if (!valid(id) || captures.length !== 1 || captures[0].name !== 'parcel' ||
      request.url !== url || request.method !== 'GET' || request.body != null ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const { site, property, polygons, pin, size } = parcel(JSON.parse(ctx.readCaptureBytes('parcel').toString()), id);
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
  await write('property', property);
  await link('property_has_parcel', 'property', await write('parcel', { parcel_identifier: pin }));
  await link('property_has_address', 'property', await write('normalized_address', site));
  await link('property_has_location', 'property', await write('location', {
    ...interior(polygons[0]), lot: null, block: null, township: null, section: null, range: null,
  }));
  await link('property_has_lot', 'property', await write('lot', {
    lot_type: size > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_size_acre: size, lot_area_sqft: Math.round(size * 43560),
    lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
    fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
    driveway_condition: null, lot_condition_issues: null,
  }));
  for (const [i, polygon] of polygons.entries())
    await link('parcel_has_geometry', 'parcel', await write('geometry', { polygon }, '_' + i));
  const href = url + '?' + Object.entries(q)
    .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A')).join('&');
  await link('property_has_file', 'property', await write('file', {
    name: 'Catoosa County GIS and Planning & Zoning, February 2026 parcel ' + pin, original_url: href, file_format: null,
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
