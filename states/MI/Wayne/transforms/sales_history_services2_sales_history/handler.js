const endpoint =
  'https://services2.arcgis.com/qvkbeam7Wirps6zC/arcgis/rest/services/assessor_property_sales_view/FeatureServer/0/query';
const key = 'parcel_id';
const clean = (s) => (s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' '));
function validStreet(name) {
  if (
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|NOT AVAILABLE|NO SITE|NO SITUS|UNDETERMINED|UNASSIGNED|UNNAMED|VACANT|NULL|NONE|TBD|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|N\/?A|LOT|UNIT|APT|SUITE|STE)\b|#/.test(
      name,
    )
  )
    throw invalidSourceRecord;
}
function postal(raw) {
  const zip = clean(raw);
  if (zip && !/^48\d{3}$/.test(zip)) throw Error('Invalid property ZIP');
  return zip || null;
}
function suffix(s) {
  if (!s) return null;
  const forms = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    COURT: 'CT',
    HIGHWAY: 'HWY',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    CIRCLE: 'CIR',
  };
  const v = forms[s] || s;
  return v[0] + v.slice(1).toLowerCase();
}
function site(number, name, dir, type, unit, city, zip) {
  validStreet(name);
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (dir && !/^(N|E|S|W|NE|NW|SE|SW)$/.test(dir)) ||
    (unit && !/^(?!UNKNOWN$|NULL$|NONE$|TBD$|NA$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MI',
    county_name: 'Wayne',
    city_name: city || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffix(type),
    unit_identifier: unit || null,
    postal_code: postal(zip),
    plus_four_postal_code: null,
    route_number: null,
  };
}

function address(r) {
  const number = clean(r.street_number),
    dir = clean(r.street_prefix),
    name = clean(r.street_name),
    unit = clean(r.unit_number);
  const base = [number, dir, name].filter(Boolean).join(' ');
  const printed = clean(r.address);
  if (!printed || !number || !name) throw Error('Missing property address components');
  const match = printed.match(/ (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/);
  if (match && unit && unit !== match[1]) throw invalidSourceRecord;
  const street = match ? printed.slice(0, match.index) : printed;
  let type = clean(r.street_type);
  // The roll has no separate suffix field. Accept only an explicit trailing street type.
  if (
    !type &&
    street.startsWith(base + ' ') &&
    /^(ST|AVE|BLVD|RD|LN|CT|DR|PL|TER|HWY|CIR|PKWY|WAY)$/.test(street.slice(base.length + 1))
  )
    type = street.slice(base.length + 1);
  if (street !== base && street !== base + ' ' + type) throw invalidSourceRecord;
  return site(number, name, dir, type, unit || match?.[1], null, r.zip_code);
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s;
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const manifest = input.captures;
  if (manifest.captures?.length !== 1 || manifest.captures[0].name !== 'record')
    throw invalidSourceRecord;
  const req = manifest.captures[0].request,
    q = req.multiValueQueryString;
  const d = JSON.parse(await readCapture('record'));
  if (
    req.method !== 'GET' ||
    req.url !== endpoint ||
    q?.where?.length !== 1 ||
    q.f?.[0] !== 'json' ||
    Object.values(q).some((v) => !Array.isArray(v) || v.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.returnGeometry?.[0] !== 'true' ||
    q.outSR?.[0] !== '4326' ||
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    !d.features.length
  )
    throw invalidSourceRecord;
  const rows = d.features.map((f) => f.attributes),
    r = rows[0];
  const where = q.where[0];
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  }
  async function emit(type, value, tag = '') {
    const name = type + tag;
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_record');
    return name;
  }
  await writeJson('source_http_request_record', req);
  const original_url =
    endpoint +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/\*/g, '%2A').replace(/'/g, '%27'),
      )
      .join('&');

  const id = r[key];
  if (Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where')
    throw Error('Unexpected parcel selectors');
  if (
    typeof id !== 'string' ||
    !/^(?=.*[1-9])[0-9][A-Za-z0-9.-]{4,34}$/.test(id) ||
    where !== key + "='" + id + "'" ||
    rows.some((row) => row[key] !== id) ||
    (manifest.request_identifier != null && manifest.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const addr = address(r);
  await emit('normalized_address', addr);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const location = { township: null, range: null, section: null, block: null, lot: null };
  async function publish() {
    await emit('property', property);
    await emit('location', location);
    await emit('file', { name: 'Detroit property sales ' + id, original_url });
    await link('property_has_address', 'property', 'normalized_address');
    await link('property_has_location', 'property', 'location');
    await link('property_has_file', 'property', 'file');
  }

  const seen = new Set();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.sale_id) || row.sale_id < 1 || seen.has(row.sale_id))
      throw invalidSourceRecord;
    seen.add(row.sale_id);
    if (JSON.stringify(address(row)) !== JSON.stringify(addr))
      throw invalidSourceRecord;
    if (row.latitude != null || row.longitude != null) {
      if (
        !Number.isFinite(row.latitude) ||
        !Number.isFinite(row.longitude) ||
        row.latitude < 41 ||
        row.latitude > 43 ||
        row.longitude < -84 ||
        row.longitude > -82
      )
        throw invalidSourceRecord;
      if (
        location.latitude != null &&
        (location.latitude !== row.latitude || location.longitude !== row.longitude)
      )
        throw invalidSourceRecord;
      location.latitude = row.latitude;
      location.longitude = row.longitude;
    }
  }
  const usage = clean(r.property_class_description);
  if (
    ['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL', 'AGRICULTURAL'].includes(usage) &&
    rows.every((x) => clean(x.property_class_description) === usage)
  )
    property.property_usage_type = usage[0] + usage.slice(1).toLowerCase();
  await publish();
  // This data group allows one primary sale. All rows retain separate source links.
  rows.sort((a, b) => date(b.sale_date).localeCompare(date(a.sale_date)) || b.sale_id - a.sale_id);
  for (const row of rows) {
    const sale = { ownership_transfer_date: date(row.sale_date) };
    if (!['True', 'False'].includes(row.is_multi_parcel_sale))
      throw invalidSourceRecord;
    const terms = clean(row.term_of_sale);
    if (row.is_multi_parcel_sale === 'False' && terms.includes('MULTI PARCEL'))
      throw invalidSourceRecord;
    if (row.amt_sale_price != null) {
      if (!Number.isFinite(row.amt_sale_price) || row.amt_sale_price < 0)
        throw invalidSourceRecord;
      // A package price is not attributable to this parcel alone.
      if (row.is_multi_parcel_sale === 'False' && row.amt_sale_price > 0)
        sale.purchase_price_amount = row.amt_sale_price;
    }
    if (terms === "03-ARM'S LENGTH" || terms === "19-MULTI PARCEL ARM'S LENGTH")
      sale.sale_type = 'TypicallyMotivated';
    const tag = '_' + row.sale_id;
    const name = await emit('sales_history', sale, tag);
    if (row === rows[0]) await link('property_has_sales_history', 'property', name);
    if (row === rows[0]) await link('sales_history_has_file', name, 'file');
  }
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
