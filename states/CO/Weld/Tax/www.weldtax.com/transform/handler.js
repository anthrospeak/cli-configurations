import * as cheerio from 'cheerio';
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
  const site = 'https://www.weldtax.com/treasurer/treasurerweb/account.jsp';
  for (const name of ['summary', 'transactions']) {
    const request = captures.find((c) => c.name === name)?.request;
    if (
      request?.url !== site ||
      request.multiValueQueryString.account?.join() !== p.ACCOUNTNO ||
      (request.multiValueQueryString.action?.join() ?? '') !== (name === 'summary' ? '' : 'tx')
    )
      throw Error('Incorrect tax account request');
  }
  const $ = cheerio.load(await readCapture('summary')),
    tx = cheerio.load(await readCapture('transactions'));
  const labels = {};
  $('#taxAccountSummary .hasLabel').each((_, el) => {
    labels[clean($(el).children('div').first().text())] = clean($(el).find('fieldset').text());
  });
  if (
    labels['ACCOUNT ID'] !== p.ACCOUNTNO ||
    labels['PARCEL NUMBER'] !== id ||
    labels['SITUS ADDRESS'] !== clean(p.SITUS) ||
    !tx('a[href="../treasurerweb/account.jsp?account=' + p.ACCOUNTNO + '"]').length
  )
    throw Error('Tax summary or history mismatch');
  const rows = (doc, selector) =>
    doc(selector)
      .toArray()
      .map((el) =>
        doc(el)
          .children('td,th')
          .toArray()
          .map((td) => clean(doc(td).text())),
      );
  function amount(text) {
    if (!/^\(?\$?[\d,]+(?:\.\d+)?\)?$/.test(text ?? '')) throw Error('Invalid tax amount');
    return Number(text.replace(/[()$,]/g, '')) * (text.startsWith('(') ? -1 : 1);
  }
  const values = rows($, '#taxAccountValueSummary tr');
  const table = rows(tx, 'table.account.stripe tbody tr');
  if (
    rows(tx, 'table.account.stripe thead tr')[0]?.join() !==
      'TAX YEAR,TYPE,EFFECTIVE DATE,AMOUNT,BALANCE' ||
    !table.length
  )
    throw Error('Unrecognized tax history');
  const years = new Map();
  for (const [year, type, date, charge] of table) {
    if (!/^\d{4}$/.test(year)) throw Error('Missing tax year');
    // The tax entity describes the annual charge. Payments and refunds
    // change the outstanding balance, not the levy.
    if (type === 'TAX' || type === 'TAX ADJUSTMENT') {
      const x = years.get(+year) ?? { cents: 0, hasBill: false };
      x.cents += Math.round(amount(charge) * 100);
      x.hasBill ||= type === 'TAX';
      years.set(+year, x);
    }
  }
  const current = Math.max(...years.keys());
  // Special assessments and penalties are outside the ad valorem tax.
  const total = values
    .filter((r) => /^TAXES \((NON-)?SCHOOL\)$/.test(r[0]))
    .reduce((sum, r) => sum + Math.round(amount(r.at(-1)) * 100), 0);
  if (!years.size || total !== years.get(current).cents)
    throw Error('Summary does not reconcile to latest annual bill');
  const school = values.find((r) => r[0] === 'TOTAL VALUE (SCHOOL)'),
    local = values.find((r) => r[0] === 'TOTAL VALUE (NON-SCHOOL)');
  const levy = (type) => amount(values.find((r) => r[1] === type)?.[2]);
  const land = values.find((r) => /-LAND\s*-/.test(r[0])),
    bldg = values.find((r) => /-IMPROVEM/.test(r[0]));
  const assessed = {
    property_market_value_amount: amount(local[1]),
    property_assessed_value_amount: amount(local[2]),
    county_taxable_value_amount: amount(local[2]),
    school_taxable_value_amount: amount(school[2]),
    millage_rate: Number((levy('SCHOOL') + levy('NON-SCHOOL')).toFixed(7)),
  };
  if (land && bldg && amount(land[1]) + amount(bldg[1]) === assessed.property_market_value_amount) {
    assessed.property_land_amount = amount(land[1]);
    assessed.property_building_amount = amount(bldg[1]);
  }
  for (const key of ['summary', 'transactions']) {
    const url = site + '?account=' + p.ACCOUNTNO + (key === 'transactions' ? '&action=tx' : '');
    await add(
      'file',
      'file_' + key,
      { name: 'Weld tax ' + key + ' ' + p.ACCOUNTNO, original_url: url },
      key,
    );
    await link('property_has_file', 'property', 'file_' + key);
  }
  const members = await layer('districts', 'Tax_Area_Auths_030624/FeatureServer/20', 'TAXDISTRICT');
  if (
    members.some((m) => m.TAXDISTRICT !== p.AREAID || Number(m.TAXYEAR) !== current) ||
    !values.some((r) => r[0].split(' ')[0] === p.AREAID)
  )
    throw Error('Tax district or roll year mismatch');
  const codes = members.map((m) => m.TAXINGAUTHORITY).sort();
  const request = captures.find((c) => c.name === 'authorities').request;
  const auth = JSON.parse(await readCapture('authorities'));
  if (
    request.url !==
      'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/Auth_Group/FeatureServer/13/query' ||
    request.multiValueQueryString.where.join() !==
      "TAXAUTHORITY IN ('" + codes.join("','") + "')" ||
    auth.exceededTransferLimit ||
    auth.features
      .map((f) => f.attributes.TAXAUTHORITY)
      .sort()
      .join() !== codes.join()
  )
    throw Error('Inconsistent taxing authority list');
  function category(name) {
    if (name === 'WELD COUNTY') return 'County';
    if (/ (CITY|TOWN)$/.test(name)) return 'Municipal';
    if (/^SCHOOL DIST/.test(name)) return 'School District';
    if (/\bWATER\b/.test(name)) return 'Water District';
    if (/\bFIRE\b/.test(name)) return 'Fire District';
    if (/\bLIBRARY\b/.test(name)) return 'Library District';
    if (/\bJUNIOR COLLEGE\b/.test(name)) return 'Community College District';
    if (/\b(METRO|CONSERVATION)\b/.test(name)) return 'Special District';
    return null;
  }
  // Municipalities, colleges and other non-school districts use the
  // non-school base in this two-basis treasurer summary.
  const kinds = auth.features.map((f) => category(clean(f.attributes.AUTHORITYNAME)));
  if (kinds.includes('Municipal')) assessed.city_taxable_value_amount = amount(local[2]);
  if (kinds.includes('Community College District'))
    assessed.college_taxable_value_amount = amount(local[2]);
  if (
    kinds.some((k) =>
      ['Special District', 'Fire District', 'Water District', 'Library District'].includes(k),
    )
  )
    assessed.special_district_taxable_value_amount = amount(local[2]);
  for (const [year, bill] of years) {
    if (!bill.hasBill || bill.cents < 0) throw Error('Incomplete tax year');
    const name = 'tax_' + year;
    const data = {
      tax_year: year,
      yearly_tax_amount: bill.cents / 100,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    };
    if (year === current) Object.assign(data, assessed);
    await add(
      'tax',
      name,
      data,
      'transactions',
      ...(year === current ? ['summary', 'districts', 'authorities'] : []),
    );
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file_transactions');
    if (year === current) await link('tax_has_file', name, 'file_summary');
  }
  // The schema allows one direct authority per property and tax.
  // Preserve the district membership evidence for every other authority.
  for (const { attributes: r } of auth.features) {
    const key = 'tax_authority_' + r.TAXAUTHORITY;
    const kind = category(clean(r.AUTHORITYNAME));
    await add(
      'tax_authority',
      key,
      {
        authority_name: r.AUTHORITYNAME,
        authority_account_identifier: r.TAXAUTHORITY,
        authority_category: kind,
      },
      'authorities',
      'districts',
    );
    if (kind === 'County') {
      await link('property_has_tax_authority', 'property', key);
      await link('tax_has_authority', 'tax_' + current, key);
    }
  }
}
