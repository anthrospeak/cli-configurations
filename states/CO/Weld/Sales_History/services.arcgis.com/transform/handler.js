const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function suffix(text) {
  const value = clean(text);
  const result =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === value);
  if (value && !result) throw Error('Unrecognized street suffix');
  return result ?? null;
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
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
      data.error ||
      data.exceededTransferLimit ||
      req?.url !==
        'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/' + path + '/query' ||
      req.multiValueQueryString?.where?.length !== 1 ||
      rows.some((r) => req.multiValueQueryString.where[0] !== field + "='" + r[field] + "'")
    )
      throw Error('Invalid or incomplete ' + name + ' selection');
    return rows;
  }
  const parcels = await layer('parcel', 'Parcels_open_data/FeatureServer/0', 'PARCEL');
  const accounts = await layer('account', 'Account_Point_open_data/FeatureServer/0', 'PARCELNO');
  const [p] = parcels,
    [a] = accounts,
    id = p.PARCEL;
  const street = clean([p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF].join(' '));
  if (
    parcels.length !== 1 ||
    accounts.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{12}$/.test(id) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    ) ||
    a.PARCELNO !== id ||
    a.ACCOUNTNO !== p.ACCOUNTNO ||
    clean(a.PROPERTYADDRESS) !== street ||
    clean(a.PROPERTYCITY) !== clean(p.LOCCITY) ||
    clean(p.SITUS) !== street + ' ' + clean(p.LOCCITY) ||
    clean(p.STREETALP) ||
    clean(p.MHSPACE) ||
    clean(p.AddressPre) ||
    clean(a.LOT) !== clean(p.LOT) ||
    (clean(a.BLOCK) || 'NONE') !== (clean(p.BLOCK) || 'NONE')
  )
    throw Error('Parcel, account or situs mismatch');
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Weld',
    city_name: clean(p.LOCCITY),
    street_number: clean(p.STREETNO),
    street_pre_directional_text: clean(p.STREETDIR) || null,
    street_name: clean(p.STREETNAME),
    street_suffix_type: suffix(p.STREETSUF),
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
  // A mailing ZIP applies only when the entire mailing street and city equal the situs.
  if (
    clean(p.ADDRESS1) === street &&
    !clean(p.ADDRESS2) &&
    clean(p.CITY) === address.city_name &&
    p.STATE === 'CO' &&
    /^\d{5}(\d{4})?$/.test(p.ZIPCODE)
  ) {
    address.postal_code = p.ZIPCODE.slice(0, 5);
    address.plus_four_postal_code = p.ZIPCODE.slice(5) || null;
  }
  await add('normalized_address', 'normalized_address', address, 'parcel', 'account');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.LEGAL) || null,
    property_type: 'LandParcel',
  };
  if (clean(p.SUBNAME)) property.subdivision = clean(p.SUBNAME);
  if (a.AcctType === 'Residential') property.property_usage_type = 'Residential';
  if (a.IMPCOUNT === 1 && a.BLTASYEARBUILT > 0) {
    property.property_structure_built_year = a.BLTASYEARBUILT;
    property.build_status = 'Improved';
  }
  await add('property', 'property', property, 'parcel', 'account');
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
      latitude: p.latitude,
      longitude: p.longitude,
    },
    'parcel',
  );
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  const points = await layer('sales', 'Sales_Point_open_data/FeatureServer/1', 'PARCELNO');
  const ledger = await layer('ledger', 'Sales2/FeatureServer/18', 'accountno');
  const transfers = new Map();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (const r of points) {
    if (
      r.PARCELNO !== id ||
      r.ACCOUNTNO !== p.ACCOUNTNO ||
      clean(r.PROPERTYADDRESS) !== street ||
      clean(r.PROPERTYCITY) !== address.city_name ||
      !r.RECEPTIONNO ||
      transfers.has(r.RECEPTIONNO) ||
      !Number.isFinite(r.SALEDATE)
    )
      throw Error('Mismatched or duplicate sale');
    transfers.set(r.RECEPTIONNO, { ...r, origin: 'sales', sources: ['sales'] });
  }
  // Sales2 includes pre-map history and no-consideration deeds. Join by
  // reception, not date. Ignore subdivision plats and placeholder sale dates.
  const seen = new Set();
  for (const r of ledger) {
    if (r.accountno !== p.ACCOUNTNO || !r.recptno || seen.has(r.recptno))
      throw Error('Conflicting account ledger');
    seen.add(r.recptno);
    if (r.deedtype === 'PLT' || !Number.isFinite(r.saledt) || day(r.saledt) === '1900-01-01')
      continue;
    const point = transfers.get(r.recptno);
    if (point) {
      if (
        day(point.SALEDATE) !== day(r.saledt) ||
        point.SALEPRICE !== r.salep ||
        clean(point.DEEDCODE) !== clean(r.deedtype)
      )
        throw Error('Sales sources disagree');
      point.sources.push('ledger');
    } else if (/^(?:SWD|WD|QC|QCD|BSD|PRD)[EN]?$/.test(r.deedtype)) {
      transfers.set(r.recptno, {
        RECEPTIONNO: r.recptno,
        SALEDATE: r.saledt,
        SALEPRICE: r.salep,
        DEEDCODE: r.deedtype,
        GRANTOR: r.grantor,
        GRANTEE: r.grantee,
        origin: 'ledger',
        sources: ['ledger'],
        excluded: r.excludereason,
      });
    }
  }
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
      '&outFields=%2A&returnGeometry=false&f=json';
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
