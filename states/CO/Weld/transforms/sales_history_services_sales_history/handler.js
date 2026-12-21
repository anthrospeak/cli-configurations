const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function addressOf(situs, city) {
  const suffixes =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'.split(
      ' ',
    );

  const placeholder =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|PENDING|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|NO LOCATION|UNINCORPORATED|N A|NA|UNIT|APT|SUITE|STE|LOT|SPACE|BOX)\b/;
  const parts = clean(situs).split(' ');
  const number = parts.shift();
  const dir = /^(?:N|E|W|S|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null;
  const suffixFor = (code) => suffixes.find((s) => s.toUpperCase() === code);
  const town = clean(city);

  const suffix = suffixFor(parts.pop());
  const name = parts.join(' ');
  if (
    !/^[1-9]\d*$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9' -]*$/.test(name) ||
    !/^[A-Z][A-Z' -]+$/.test(town) ||
    placeholder.test(name) ||
    placeholder.test(town) ||
    /^(?:N|E|W|S|NE|NW|SE|SW)\b/.test(town)
  )
    throw Error('Missing or ambiguous property situs');
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Weld',
    city_name: town,
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const expected = ['sales', 'ledger'];
  if (
    captures.length !== expected.length ||
    expected.some((name) => !captures.some((c) => c.name === name && c.request?.method === 'GET'))
  )
    throw invalidSourceRecord;
  const requests = {};
  let serial = 0;
  for (const capture of captures) {
    const key = 'source_http_request_' + ++serial;
    requests[capture.name] = key;
    await writeJson(key, capture.request);
  }
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  }
  async function add(type, name, data, ...sources) {
    await writeJson(name, data);
    for (const key of sources) await link(type + '_has_source_http_request', name, requests[key]);
  }
  async function layer(name, path, field) {
    const req = captures.find((c) => c.name === name)?.request;
    const data = JSON.parse(await readCapture(name));
    const rows = data.features?.map((f) => f.attributes);
    if (
      !rows?.length ||
      req?.method !== 'GET' ||
      req.multiValueQueryString?.outFields?.join() !== '*' ||
      data.error ||
      data.exceededTransferLimit ||
      req?.url !==
        'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/' + path + '/query' ||
      req.multiValueQueryString?.where?.length !== 1 ||
      rows.some((r) => req.multiValueQueryString.where[0] !== field + "='" + r[field] + "'")
    )
      throw invalidSourceRecord;
    if (name === 'sales') {
      if (
        data.spatialReference?.wkid !== 4326 ||
        req.multiValueQueryString?.outSR?.join() !== '4326'
      )
        throw Error('Missing WGS84 coordinates');
      return data.features.map((f) => ({ ...f.attributes, geometry: f.geometry }));
    }
    return rows;
  }

  const points = await layer('sales', 'Sales_Point_open_data/FeatureServer/1', 'PARCELNO');
  const p = points.reduce((a, b) => (a.SALEDATE > b.SALEDATE ? a : b));
  const id = p.PARCELNO;
  const street = clean(p.PROPERTYADDRESS);
  const address = addressOf(street, clean(p.PROPERTYCITY));
  const stable = ['SUBDIVISIONNAME', 'BLOCK', 'LOT', 'TOWNSHIP', 'RANGE', 'SECTION'];
  if (
    typeof id !== 'string' ||
    !/^(?!0{12})\d{12}$/.test(id) ||
    !/^R\d+$/.test(p.ACCOUNTNO) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    ) ||
    points.some((r) => stable.some((k) => clean(r[k]) !== clean(p[k])))
  )
    throw invalidSourceRecord;
  await add('normalized_address', 'normalized_address', address, 'sales');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
  };
  if (clean(p.SUBDIVISIONNAME)) property.subdivision = clean(p.SUBDIVISIONNAME);
  if (p.PROPERTYTYPE === 'Residential') property.property_usage_type = 'Residential';
  if (p.IMPCOUNT === 1 && p.BLTASYEARBUILT > 0) {
    property.property_structure_built_year = p.BLTASYEARBUILT;
    property.build_status = 'Improved';
  }
  await add('property', 'property', property, 'sales');
  const value = (v) => (clean(v) && clean(v) !== 'NONE' ? clean(v) : null);
  await add(
    'location',
    'location',
    {
      lot: value(p.LOT),
      block: value(p.BLOCK),
      township: value(p.TOWNSHIP),
      range: value(p.RANGE),
      section: value(p.SECTION),
      latitude: p.geometry?.y,
      longitude: p.geometry?.x,
    },
    'sales',
  );
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  const ledger = await layer('ledger', 'Sales2/FeatureServer/18', 'accountno');
  const transfers = new Map();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (const r of points) {
    if (
      r.PARCELNO !== id ||
      r.ACCOUNTNO !== p.ACCOUNTNO ||
      clean(r.PROPERTYADDRESS) !== street ||
      clean(r.PROPERTYCITY) !== address.city_name ||
      typeof r.RECEPTIONNO !== 'string' ||
      !/^\d+$/.test(r.RECEPTIONNO) ||
      transfers.has(r.RECEPTIONNO) ||
      !Number.isFinite(r.SALEDATE) ||
      r.SALEDATE <= Date.UTC(1900, 0, 1)
    )
      throw invalidSourceRecord;
    transfers.set(r.RECEPTIONNO, { ...r, origin: 'sales', sources: ['sales'] });
  }
  // Sales2 includes pre-map history and no-consideration deeds. Join by
  // reception, not date. Ignore subdivision plats and placeholder sale dates.
  const seen = new Set();
  for (const r of ledger) {
    if (
      r.accountno !== p.ACCOUNTNO ||
      typeof r.recptno !== 'string' ||
      !/^\d+$/.test(r.recptno) ||
      seen.has(r.recptno)
    )
      throw Error('Conflicting account ledger');
    if (
      transfers.has(r.recptno) &&
      (r.deedtype === 'PLT' || !Number.isFinite(r.saledt) || day(r.saledt) === '1900-01-01')
    )
      throw invalidSourceRecord;
    seen.add(r.recptno);
    if (r.deedtype === 'PLT') continue;
    if (!Number.isFinite(r.saledt) || day(r.saledt) === '1900-01-01') {
      if (r.salep || r.grantor || r.grantee) throw Error('Missing transfer date');
      continue;
    }
    const point = transfers.get(r.recptno);
    if (point) {
      if (
        day(point.SALEDATE) !== day(r.saledt) ||
        point.SALEPRICE !== r.salep ||
        clean(point.DEEDCODE) !== clean(r.deedtype)
      )
        throw Error('Sales sources disagree');
      point.sources.push('ledger');
    } else {
      if (!/^(?:SWD|WD|QC|QCD|BSD|PRD)[EN]?$/.test(r.deedtype))
        throw Error('Unrecognized ledger instrument');
      transfers.set(r.recptno, {
        RECEPTIONNO: r.recptno,
        SALEDATE: r.saledt,
        SALEPRICE: r.salep,
        DEEDCODE: r.deedtype,
        origin: 'ledger',
        sources: ['ledger'],
        excluded: r.excludereason,
      });
    }
  }
  if (points.some((r) => !seen.has(r.RECEPTIONNO)))
    throw Error('Missing mapped reception in sales history');
  const ordered = [...transfers.values()].sort(
    (x, y) => y.SALEDATE - x.SALEDATE || Number(y.RECEPTIONNO) - Number(x.RECEPTIONNO),
  );
  for (const [i, row] of ordered.entries()) {
    const sale = { ownership_transfer_date: day(row.SALEDATE) };
    // Multi-account consideration belongs to the transaction as a whole.
    if (
      (row.AccountsInSale === 1 || (row.origin === 'ledger' && !row.excluded)) &&
      Number.isFinite(row.SALEPRICE) &&
      row.SALEPRICE > 0
    )
      sale.purchase_price_amount = row.SALEPRICE;
    const key = i === 0 ? 'sales_history' : 'sales_history_' + i;
    await add('sales_history', key, sale, ...row.sources);
    // Only the latest transfer can take the singular direct relationship.
    if (i === 0) await link('property_has_sales_history', 'property', key);
  }
  for (const source of ['sales', 'ledger']) {
    const request = captures.find((c) => c.name === source).request;
    const url =
      request.url +
      '?where=' +
      encodeURIComponent(request.multiValueQueryString.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=' +
      (source === 'sales' ? 'true' : 'false') +
      '&outSR=4326&f=json';
    const name = 'file_' + source;
    await add(
      'file',
      name,
      { name: 'Weld ' + source + ' for parcel ' + id, original_url: url },
      source,
    );
    await link('property_has_file', 'property', name);
    if (source === ordered[0].origin) await link('sales_history_has_file', 'sales_history', name);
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
