const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
function street(v) {
  const words = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    PARKWAY: 'PKWY',
    STREET: 'ST',
    PLACE: 'PL',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    LANE: 'LN',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  };
  return upper(v)
    .replace(/\./g, '')
    .split(' ')
    .map((s) => words[s] || s)
    .join(' ');
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = new Map();
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name)) throw Error('Repeated capture');
    requests.set(name, request);
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  }
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, data, ...sources) {
    await writeJson(name, data);
    const kind = name.replace(/_\d+$/, '');
    for (const key of sources) {
      if (!requests.has(key)) throw Error('Missing ' + key);
      await link(
        kind + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
    }
  }
  const id = requests
    .get('parcels')
    ?.multiValueQueryString?.where?.[0]?.match(/^PARCELNB='([A-Z0-9]{13})'$/)?.[1];
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw Error('Parcel mismatch');
  async function gis(layer) {
    const key = layer.toLowerCase().replace(/_/g, '-');
    const req = requests.get(key);
    const field = layer === 'Building_Permits_Eye_On_Adams' ? 'Parcel_' : 'PARCELNB';
    if (
      req?.url !==
        'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/' +
          layer +
          '/FeatureServer/0/query' ||
      req.multiValueQueryString.where.join() !== field + "='" + id + "'"
    )
      throw Error('Mismatched GIS request');
    const data = JSON.parse(await readCapture(key));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw Error('Incomplete ' + layer);
    return data.features.map(({ attributes: a, geometry }) => {
      if (
        (a[field] ?? a.parcelnb) !== id ||
        ((a.PIN ?? a.pin) != null && (a.PIN ?? a.pin) !== id.slice(1))
      )
        throw Error('Conflicting parcel number');
      return { ...a, geometry };
    });
  }
  const parcels = await gis('Parcels'),
    points = await gis('Addresses');
  if (parcels.length !== 1 || points.length !== 1) throw Error('Ambiguous parcel or situs');
  const [p] = parcels,
    [point] = points;
  const account = point.Acct_Nb;
  const line = clean(
    [p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF, p.STREETPOSTDIR].join(' '),
  );
  if (
    [
      ['St_Num', 'STREETNO'],
      ['St_Dir', 'STREETDIR'],
      ['St_Name', 'STREETNAME'],
      ['St_Type', 'STREETSUF'],
    ].some(([a, b]) => upper(point[a]) !== upper(p[b]))
  )
    throw Error('Situs components disagree');
  if (
    !account ||
    !clean(p.STREETNO) ||
    !clean(p.STREETNAME) ||
    clean(p.STREETALP) ||
    clean(point.Unit) ||
    clean(point.MH_Space) ||
    street(line) !== street(p.CONCATADDR1) ||
    street(line) !== street(point.ADDR_FULL)
  )
    throw Error('Incomplete or conflicting unit or street');
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: upper(p.LOCCITY) || null,
    postal_code: clean(p.LOCZIP) || null,
    plus_four_postal_code: null,
    street_number: clean(p.STREETNO),
    street_name: upper(p.STREETNAME),
    street_pre_directional_text: upper(p.STREETDIR) || null,
    street_post_directional_text: upper(p.STREETPOSTDIR) || null,
    street_suffix_type:
      clean(p.STREETSUF)
        .toLowerCase()
        .replace(/^./, (x) => x.toUpperCase()) || null,
    unit_identifier: null,
    route_number: null,
  };
  await entity('normalized_address', site, 'parcels', 'addresses');

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LEGAL) || null,
    subdivision: clean(p.SUBNAME) || null,
  };
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw Error('Request identifier mismatch');

  const legal = upper(p.LEGAL);
  const { x, y } = point.geometry;
  if (!(x >= -106 && x <= -103 && y >= 39 && y <= 41))
    throw Error('Expected Colorado address point');
  await entity(
    'location',
    {
      lot: legal.match(/\bLOT[: ]+([\w-]+)/)?.[1] ?? null,
      block: legal.match(/\bBL(?:OC)?K[: ]+([\w-]+)/)?.[1] ?? null,
      township: null,
      section: null,
      range: null,
      longitude: x,
      latitude: y,
    },
    'parcels',
    'addresses',
  );
  async function attachLocation() {
    await link('property_has_location', 'property', 'location');
    await link('property_has_address', 'property', 'normalized_address');
  }

  const sales = await gis('Property_Sales');
  sales.sort((a, b) => b.saledt - a.saledt || b.OBJECTID - a.OBJECTID);
  const counts = new Map();
  if (requests.has('receptions')) {
    const lookup = JSON.parse(await readCapture('receptions'));
    if (
      lookup.error ||
      lookup.exceededTransferLimit ||
      requests.get('receptions').url !== requests.get('property-sales').url
    )
      throw Error('Invalid reception lookup');
    for (const { attributes: r } of lookup.features) {
      if (counts.has(r.recptno) || !(r.parcels >= 1)) throw Error('Ambiguous reception lookup');
      counts.set(r.recptno, r.parcels);
    }
  }
  async function writeSale(r, index) {
    if (
      r.accountno !== account ||
      !Number.isFinite(r.saledt) ||
      (r.recptno && !counts.has(r.recptno))
    )
      throw Error('Unmatched sale or missing sale date');
    const value = { ownership_transfer_date: new Date(r.saledt).toISOString().slice(0, 10) };
    if (counts.get(r.recptno) === 1 && Number.isFinite(r.salep) && r.salep >= 0)
      value.purchase_price_amount = r.salep;
    const name = 'sales_history_' + (index + 1);
    await entity(name, value, 'property-sales', ...(r.recptno ? ['receptions'] : []));
    return name;
  }

  await entity('property', property, 'parcels');
  await attachLocation();
  if (!sales.length) throw Error('No assessor sales');
  // This group permits a single direct transfer. Preserve the full series
  // through sale source links and one property file per reception.
  for (const [i, r] of sales.entries()) {
    const sale = await writeSale(r, i);
    const file = 'file_' + (i + 1);
    const selection = r.recptno
      ? 'where=parcelnb%3D%27' +
        id +
        '%27%20AND%20recptno%3D%27' +
        encodeURIComponent(r.recptno) +
        '%27'
      : 'objectIds=' + r.OBJECTID;
    await entity(
      file,
      {
        name: 'Adams County transfer ' + (r.recptno || r.OBJECTID),
        original_url:
          requests.get('property-sales').url + '?' + selection + '&outFields=%2A&f=json',
      },
      'property-sales',
    );
    await link('property_has_file', 'property', file);
    if (!i) {
      await link('property_has_sales_history', 'property', sale);
      await link('sales_history_has_file', sale, file);
    }
  }
}
