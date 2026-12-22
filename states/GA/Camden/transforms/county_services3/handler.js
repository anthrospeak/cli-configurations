// Camden County Board of Commissioners, Juvare Parcels, layer 0.
const url = 'https://services3.arcgis.com/feUM6sTOP0Mfde8s/arcgis/rest/services/Juvare_Parcels/FeatureServer/0/query';
const valid = id => typeof id === 'string' &&
  /^(?![0 ]+$)(?:[KS]\d{2}|\d{3}[A-Z]?)(?: *\d{2})? {0,4}\d{3}(?:[A-Z]\d{0,3}|\d{2}[A-Z]?)?$/.test(id);
const query = id => ({
  where: [(id.includes(' ') ? 'Name' : 'GISParcel') + "='" + id + "'"],
  outFields: ['*'], outSR: ['4326'], returnGeometry: ['true'], f: ['json'],
});
function point(longitude, latitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < 30.7104 || latitude > 31.1701 || longitude < -81.9376 || longitude > -81.4014)
    throw invalidSourceRecord;
  return { latitude, longitude };
}
function parcel(data, id) {
  const feature = data.features?.[0], a = feature?.attributes;
  if (!valid(id) || data.error || data.exceededTransferLimit ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(data.features) || data.features.length !== 1 ||
      !valid(a?.Name) || a.Name !== a.PARCEL_NO || a.GISParcel !== a.Name.replaceAll(' ', '') ||
      ![a.Name, a.GISParcel].includes(id) || !Number.isSafeInteger(a.REALKEY_1) ||
      a.REALKEY_1 <= 0 || a.RealKey !== String(a.REALKEY_1) ||
      a.IsSeed !== 0 || a.RetiredByR?.trim())
    throw invalidSourceRecord;

  // STREET_NAM is the base street name. There is no situs locality or unit column.
  const name = a.STREET_NAM?.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!Number.isSafeInteger(a.HOUSE_NO) || a.HOUSE_NO < 1 || a.HOUSE_NO > 99998 ||
      !name || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|UNIT|STE|SUITE|BLDG|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+|REDACTED|NOT PROVIDED|UNDEFINED|NO STREET|NONAME|T B D|NOT SET|NO NUMBER|UNLISTED|NOT APPLICABLE|AND|OR)\b/.test(name) ||
      /\b(?:RD|ST|DR|LN|CT|AVE|WAY|CIR) \d/.test(name))
    throw invalidSourceRecord;
  const site = {
    street_number: String(a.HOUSE_NO), street_name: name,
    street_suffix_type: null, street_pre_directional_text: null, street_post_directional_text: null,
    unit_identifier: null, route_number: null, city_name: null,
    state_code: 'GA', country_code: 'US', postal_code: null, plus_four_postal_code: null,
    county_name: 'Camden',
  };
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  let acres = 0;
  const polygons = rings.map(ring => {
    if (!Array.isArray(ring) || ring.length < 4 ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
        ring.some(v => !Array.isArray(v) || v.length !== 2))
      throw invalidSourceRecord;
    const polygon = ring.map(([x, y]) => point(x, y));
    const signed = ring.slice(1).reduce((sum, [x, y], i) =>
      sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (signed <= 0) throw Error('Interior or degenerate ring');
    // Check Calculated's units against the local projection of the returned boundary.
    acres += signed / 2 * 111195 ** 2 * Math.cos(ring[0][1] * Math.PI / 180) / 4046.8564224;
    return polygon;
  });
  if (!Number.isFinite(a.Calculated) || a.Calculated <= 0 || Math.abs(acres / a.Calculated - 1) > 0.02)
    throw Error('Unverified calculated acreage');
  const property = {
    parcel_identifier: a.Name, property_type: 'LandParcel', property_legal_description_text: null,
  };
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' };
  if (Object.hasOwn(usage, a.DIGCLASS)) property.property_usage_type = usage[a.DIGCLASS];
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (!Number.isInteger(a.YR_BUILT) || a.YR_BUILT < 1600 || a.YR_BUILT > 2026)
      throw Error('Invalid year built');
    property.property_structure_built_year = a.YR_BUILT;
  }
  const area = a.HEATEDAREA?.trim();
  if (area && !/^(?:NULL|0)$/.test(area)) {
    if (!/^[1-9]\d{1,8}$/.test(area)) throw invalidSourceRecord;
    property.area_under_air = area;
  }
  return { site, property, polygons, pin: a.Name, size: a.Calculated };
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
  const id = /^(?:Name|GISParcel)='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1];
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
    name: 'Camden County GA Parcels ' + pin, original_url: href, file_format: null,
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
