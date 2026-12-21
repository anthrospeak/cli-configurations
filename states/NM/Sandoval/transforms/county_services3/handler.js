// Sandoval County Assessor's Office, SCMapping. Reference use only.
const layer =
  'https://services3.arcgis.com/CkhxOCyQmitz4nLa/arcgis/rest/services/Sandoval_County_Parcels/FeatureServer/0/query';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function row(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes;
  if (
    !/^[1-9]\d{12}$/.test(id) ||
    a.Parcel_ID !== id ||
    (clean(a.TEXT_STRIN) && clean(a.TEXT_STRIN) !== id)
  )
    throw invalidSourceRecord;
  return a;
}
function street(line) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|W|E) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PASS|PKWY|PL|RD|ST|TER|TRL|WAY)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:#|APT |UNIT |SUITE |STE )([A-Z0-9-]+))?$/.exec(
      line,
    );
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|VACANT|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|UNDETERMINED|TBD|NULL|NONE|NA|LOT|BOX|SPACE|TRLR)\b/.test(
      line,
    ) ||
    /\b(?:UNIT|SUITE|APT|STE)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    country_code: 'US',
    state_code: 'NM',
    county_name: 'Sandoval',
  };
}
function lot(acres, feet) {
  return {
    lot_size_acre: acres,
    lot_area_sqft: feet,
    lot_type: (acres ? acres > 0.25 : feet > 10890)
      ? 'GreaterThanOneQuarterAcre'
      : 'LessThanOrEqualToOneQuarterAcre',
    lot_length_feet: null,
    lot_width_feet: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  };
}
function coordinate(value) {
  const m = /^(-?\d+)° (\d{1,2})' (\d+(?:\.\d+)?)"$/.exec(clean(value));
  if (!m || +m[2] >= 60 || +m[3] >= 60) return null;
  return +(Math.sign(+m[1]) * (Math.abs(+m[1]) + +m[2] / 60 + +m[3] / 3600)).toFixed(7);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [cap] = input.captures.captures,
    r = cap?.request,
    q = r?.multiValueQueryString;
  const id = /^Parcel_ID='(\d{13})'$/.exec(q?.where?.join())?.[1];
  if (
    input.captures.captures.length !== 1 ||
    cap?.name !== 'parcel' ||
    r.url !== layer ||
    r.method !== 'GET' ||
    !id ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'false' ||
    q.f?.join() !== 'json' ||
    Object.keys(q).length !== 4
  )
    throw invalidSourceRecord;
  const a = row(JSON.parse(await readCapture('parcel')), id);
  const address = street(clean(a.Situs).toUpperCase());
  // Unit can refer to a subdivision. Require independent clarity in the printed situs.
  if (
    clean(a.Floor) ||
    [a.Suite, a.Unit].some(
      (value) => clean(value) && clean(value).toUpperCase() !== address.unit_identifier,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  await writeJson('source_http_request', r);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  async function emit(name, value) {
    await writeJson(name, value);
    await link(name + '_has_source_http_request', name, 'source_http_request');
    if (name !== 'property')
      await link('property_has_' + (name === 'normalized_address' ? 'address' : name), 'property', name);
  }
  await emit('property', {
    parcel_identifier: a.Parcel_ID,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    subdivision: clean(a.Sub) || undefined,
  });
  await emit('parcel', { parcel_identifier: a.Parcel_ID });
  await emit('normalized_address', address);
  const loc = {
    section: null,
    township: null,
    range: null,
    block: clean(a.Block) || null,
    lot: clean(a.Lot) || null,
  };
  const lat = coordinate(a.Lat),
    lng = coordinate(a.Long);
  if (lat > 34 && lat < 37 && lng < -105 && lng > -109) {
    if (
      (a.Latitude && Math.abs(a.Latitude - lat) > 0.0001) ||
      (a.Longitude && Math.abs(a.Longitude - lng) > 0.0001)
    )
      throw invalidSourceRecord;
    loc.latitude = lat;
    loc.longitude = lng;
  }
  await emit('location', loc);
  const acres = Number(/^(\d+(?:\.\d+)?)\s*ac(?:res?)?$/i.exec(clean(a.Acrage))?.[1]);
  if (acres > 0) await emit('lot', lot(acres, null));
  await emit('file', {
    name: 'Sandoval County assessor parcel ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  });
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
