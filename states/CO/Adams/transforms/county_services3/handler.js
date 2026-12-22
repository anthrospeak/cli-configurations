const projection = {
  Parcels:
    'PIN,PARCELNB,SUBNAME,STREETNO,STREETDIR,STREETNAME,STREETSUF,STREETPOSTDIR,STREETALP,LOCCITY,LOCZIP,CONCATADDR1,CONCATADDR2,LEGAL',
  Addresses: 'PIN,PARCELNB,St_Num,St_Dir,St_Name,St_Type,Unit,MH_Space,ADDR_FULL',
  Property_Sales: 'pin,parcelnb,recptno,book,page,deedtype,saledt,salep',
};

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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const requests = new Map();
  for (const { name, request } of input.captures.captures) {
    if (
      !['parcels', 'addresses', 'property-sales', 'receptions'].includes(name) ||
      request.method !== 'GET' ||
      Object.keys(request).length !== 3 ||
      !request.multiValueQueryString
    )
      throw invalidSourceRecord;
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
  if (!id) throw invalidSourceRecord;
  async function gis(layer) {
    const key = layer.toLowerCase().replace(/_/g, '-');
    const req = requests.get(key);
    const field = 'PARCELNB';
    const hasGeometry = layer !== 'Property_Sales';
    const query = req?.multiValueQueryString;
    if (
      req?.url !==
        'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/' +
          layer +
          '/FeatureServer/0/query' ||
      Object.keys(query).length !== (hasGeometry ? 5 : 4) ||
      query.f?.join() !== 'json' ||
      query.outFields?.join() !== projection[layer] ||
      query.returnGeometry?.join() !== String(hasGeometry) ||
      (hasGeometry && query.outSR?.join() !== '4326') ||
      query.where?.join() !== field + "='" + id + "'"
    )
      throw invalidSourceRecord;
    const data = JSON.parse(await readCapture(key));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw invalidSourceRecord;
    const fields = new Set(projection[layer].split(','));
    if (
      data.fields?.some((f) => !fields.has(f.name)) ||
      (hasGeometry && data.spatialReference?.wkid !== 4326)
    )
      throw invalidSourceRecord;
    return data.features.map(({ attributes: a, geometry }) => {
      if (
        !a ||
        Object.keys(a).length !== fields.size ||
        Object.keys(a).some((k) => !fields.has(k)) ||
        (a[field] ?? a.parcelnb) !== id ||
        (a.PIN ?? a.pin) !== id.slice(1) ||
        (a.PARCELNB != null && a.parcelnb != null && a.PARCELNB !== a.parcelnb) ||
        (a.PIN != null && a.pin != null && a.PIN !== a.pin)
      )
        throw invalidSourceRecord;
      return { ...a, geometry };
    });
  }
  const parcels = await gis('Parcels'),
    points = await gis('Addresses');
  if (parcels.length !== 1 || points.length !== 1) throw invalidSourceRecord;
  const [p] = parcels,
    [point] = points;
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
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*$/.test(clean(p.STREETNO)) ||
    !/[A-Z]/.test(upper(p.STREETNAME)) ||
    !clean(p.STREETSUF) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|NO ADDRESS|UNNAMED|NOT ASSIGNED|N\/A|UNIT|APT|STE|SUITE)\b|#/.test(
      upper(line + ' ' + p.LOCCITY),
    ) ||
    (clean(p.LOCZIP) && !/^(?!00000)\d{5}(?:-?\d{4})?$/.test(clean(p.LOCZIP))) ||
    (clean(p.CONCATADDR2) &&
      upper(p.CONCATADDR2).replace(/-/g, '') !==
        clean([upper(p.LOCCITY), 'CO', clean(p.LOCZIP).replace(/-/g, '')].join(' '))) ||
    clean(p.STREETALP) ||
    clean(point.Unit) ||
    clean(point.MH_Space) ||
    street(line) !== street(p.CONCATADDR1) ||
    street(line) !== street(point.ADDR_FULL)
  )
    throw invalidSourceRecord;
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: upper(p.LOCCITY) || null,
    postal_code: clean(p.LOCZIP).slice(0, 5) || null,
    plus_four_postal_code: clean(p.LOCZIP).replace(/-/g, '').slice(5) || null,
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
    throw invalidSourceRecord;

  const legal = upper(p.LEGAL);
  const { x, y } = point.geometry ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(x >= -106 && x <= -103 && y >= 39 && y <= 41))
    throw invalidSourceRecord;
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
  const docs = sales.map((r) => r.recptno);
  if (
    docs.some((d) => typeof d !== 'string' || !/^[A-Z0-9-]+$/.test(d)) ||
    new Set(docs).size !== docs.length ||
    requests.has('receptions') !== docs.length > 0
  )
    throw invalidSourceRecord;
  const counts = new Map();
  if (requests.has('receptions')) {
    const lookup = JSON.parse(await readCapture('receptions'));
    const query = requests.get('receptions').multiValueQueryString;
    const where = 'recptno IN (' + docs.map((d) => "'" + d + "'").join(',') + ')';
    if (
      lookup.error ||
      !Array.isArray(lookup.features) ||
      Object.keys(query).length !== 5 ||
      query.f?.join() !== 'json' ||
      query.returnGeometry?.join() !== 'false' ||
      lookup.exceededTransferLimit ||
      requests.get('receptions').url !== requests.get('property-sales').url ||
      query.where?.join() !== where ||
      query.groupByFieldsForStatistics?.join() !== 'recptno' ||
      query.outStatistics?.join() !==
        JSON.stringify([
          {
            statisticType: 'count',
            onStatisticField: 'parcelnb',
            outStatisticFieldName: 'parcels',
          },
        ])
    )
      throw invalidSourceRecord;
    for (const { attributes: r } of lookup.features) {
      if (
        !r ||
        Object.keys(r).length !== 2 ||
        !docs.includes(r.recptno) ||
        counts.has(r.recptno) ||
        !Number.isSafeInteger(r.parcels) ||
        r.parcels < 1
      )
        throw invalidSourceRecord;
      counts.set(r.recptno, r.parcels);
    }
  }
  sales.sort((a, b) => b.saledt - a.saledt || (a.recptno < b.recptno ? 1 : -1));
  async function writeSale(r, index) {
    if (
      [r.book, r.page, r.deedtype].some((v) => v != null && typeof v !== 'string') ||
      !Number.isSafeInteger(r.saledt) ||
      !Number.isFinite(new Date(r.saledt).getTime()) ||
      (r.salep != null && (!Number.isFinite(r.salep) || r.salep < 0)) ||
      !counts.has(r.recptno)
    )
      throw invalidSourceRecord;
    const value = { ownership_transfer_date: new Date(r.saledt).toISOString().slice(0, 10) };
    if (counts.get(r.recptno) === 1 && Number.isFinite(r.salep) && r.salep >= 0)
      value.purchase_price_amount = r.salep;
    const name = 'sales_history_' + (index + 1);
    await entity(name, value, 'property-sales', 'receptions');
    return name;
  }

  await entity('property', property, 'parcels');
  await attachLocation();
  await entity('parcel', { parcel_identifier: id }, 'parcels');
  await link('property_has_parcel', 'property', 'parcel');
  await entity('geometry', { latitude: y, longitude: x }, 'addresses');
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry');
  const rings = p.geometry?.rings;
  if (rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }));
    await entity('geometry_1', { polygon }, 'parcels');
    await link('parcel_has_geometry', 'parcel', 'geometry_1');
  }
  for (const [i, r] of sales.entries()) {
    const sale = await writeSale(r, i);
    await link('property_has_sales_history', 'property', sale);
    const deed = {};
    const kind = {
      WD: 'Warranty Deed',
      SWD: 'Special Warranty Deed',
      QC: 'Quitclaim Deed',
      QCD: 'Quitclaim Deed',
      PTD: "Trustee's Deed",
    }[r.deedtype];
    if (kind) deed.deed_type = kind;
    if (r.recptno) deed.instrument_number = r.recptno;
    if (r.book) deed.book = r.book;
    if (r.page) deed.page = r.page;
    if (Object.keys(deed).length) {
      const key = 'deed_' + (i + 1);
      await entity(key, deed, 'property-sales');
      await link('sales_history_has_deed', sale, key);
    }
  }
}
const invalidSourceRecord = Symbol('invalidSourceRecord');

export async function handler(context) {
  const archive = context.input?.captures;
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT');
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE');
  if (
    archive.captures.some((c) => !c?.name || !c.request) ||
    new Set(archive.captures.map((c) => c.name)).size !== archive.captures.length
  ) {
    return context.reject('INVALID_CAPTURE_METADATA');
  }
  const input = context.input;

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = [];
  try {
    await mapPreparedRecord({
      ...context,
      input,
      writeJson: (...args) => {
        pending.push(['writeJson', args]);
      },
      writeRelationship: (...args) => {
        pending.push(['writeRelationship', args]);
      },
    });
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE');
    throw error;
  }
  for (const [method, args] of pending) await context[method](...args);
}
