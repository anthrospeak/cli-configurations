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
    throw Error('Invalid Camden parcel coordinate');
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
    throw Error('Missing or inconsistent Camden parcel');

  // STREET_NAM is the base street name. There is no situs locality or unit column.
  const name = a.STREET_NAM?.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!Number.isSafeInteger(a.HOUSE_NO) || a.HOUSE_NO < 1 || a.HOUSE_NO > 99998 ||
      !name || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|UNIT|STE|SUITE|BLDG|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+|REDACTED|NOT PROVIDED|UNDEFINED|NO STREET|NONAME|T B D|NOT SET|NO NUMBER|UNLISTED|NOT APPLICABLE|AND|OR)\b/.test(name) ||
      /\b(?:RD|ST|DR|LN|CT|AVE|WAY|CIR) \d/.test(name))
    throw Error('Missing or ambiguous Camden situs');
  const site = {
    street_number: String(a.HOUSE_NO), street_name: name,
    street_suffix_type: null, street_pre_directional_text: null, street_post_directional_text: null,
    unit_identifier: null, route_number: null, city_name: null,
    state_code: 'GA', country_code: 'US', postal_code: null, plus_four_postal_code: null,
    county_name: 'Camden',
  };
  const rings = feature.geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) throw Error('Missing parcel polygon');
  let acres = 0;
  const polygons = rings.map(ring => {
    if (!Array.isArray(ring) || ring.length < 4 ||
        JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
        ring.some(v => !Array.isArray(v) || v.length !== 2))
      throw Error('Invalid parcel boundary');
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
    if (!/^[1-9]\d{1,8}$/.test(area)) throw Error('Invalid heated area');
    property.area_under_air = area;
  }
  return { site, property, polygons, pin: a.Name, size: a.Calculated };
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only a Camden parcel_id string');
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) });
  if (response.status !== 200) throw Error('Camden GIS HTTP ' + response.status);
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
