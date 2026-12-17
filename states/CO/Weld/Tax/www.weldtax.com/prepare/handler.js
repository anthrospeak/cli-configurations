const base = 'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/';
export async function fetch({ input, tools }) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.source_identifier,
    input.request_identifier,
  ].filter((x) => x != null);
  const id = ids[0];
  if (
    typeof id !== 'string' ||
    !/^\d{12}$/.test(id) ||
    ids.some((x) => x !== id) ||
    (input.county && input.county !== 'Weld')
  )
    throw Error('Expected one Weld parcel number as twelve digits');
  const query =
    typeof input.multiValueQueryString === 'string'
      ? JSON.parse(input.multiValueQueryString)
      : input.multiValueQueryString;
  if (query && (query.where?.length !== 1 || query.where[0] !== "PARCEL='" + id + "'"))
    throw Error('Seed selection conflicts with parcel');
  async function layer(name, path, key, value = id) {
    const reply = await tools.http.request({
      url: base + path + '/query',
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + value + "'"],
        outFields: ['*'],
        returnGeometry: ['false'],
        f: ['json'],
      },
    });
    if (reply.status !== 200) throw Error(name + ' HTTP ' + reply.status);
    const data = reply.json();
    if (
      data.error ||
      data.exceededTransferLimit ||
      !data.features?.length ||
      data.features.some((f) => f.attributes[key] !== value)
    )
      throw Error('Incomplete or mismatched ' + name);
    await tools.capture.save(name, reply);
    return data.features.map((f) => f.attributes);
  }
  const rows = await layer('parcel', 'Parcels_open_data/FeatureServer/0', 'PARCEL');
  if (rows.length !== 1 || !/^R\d+$/.test(rows[0].ACCOUNTNO))
    throw Error('Ambiguous parcel or missing real property account');
  const p = rows[0];
  const clean = (s) =>
    String(s ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toUpperCase();
  const street = clean([p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF].join(' '));
  if (
    !clean(p.STREETNO) ||
    !clean(p.STREETNAME) ||
    !clean(p.LOCCITY) ||
    clean(p.STREETALP) ||
    clean(p.MHSPACE) ||
    clean(p.AddressPre) ||
    clean(p.SITUS) !== street + ' ' + clean(p.LOCCITY)
  )
    throw Error('Missing or ambiguous situs');
  const accounts = await layer('account', 'Account_Point_open_data/FeatureServer/0', 'PARCELNO');
  if (
    accounts.length !== 1 ||
    accounts[0].ACCOUNTNO !== p.ACCOUNTNO ||
    clean(accounts[0].PROPERTYADDRESS) !== street ||
    clean(accounts[0].PROPERTYCITY) !== clean(p.LOCCITY)
  )
    throw Error('Account situs mismatch');
  // The public "Search Tax Accounts" button starts an anonymous guest session.
  const site = 'https://www.weldtax.com/treasurer/';
  const login = await tools.http.get(site + 'web/login.jsp');
  if (
    login.status !== 200 ||
    !tools.cheerio.load(login.text())(
      'form[action^="../web/loginPOST.jsp"] input[name="guest"][value="true"]',
    ).length
  )
    throw Error('Public tax search unavailable');
  const start = await tools.http.request({
    url: site + 'web/loginPOST.jsp',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'guest=true&submit=',
  });
  if (![200, 302, 303].includes(start.status)) throw Error('Tax search HTTP ' + start.status);
  for (const name of ['summary', 'transactions']) {
    const response = await tools.http.get(
      site +
        'treasurerweb/account.jsp?account=' +
        p.ACCOUNTNO +
        (name === 'transactions' ? '&action=tx' : ''),
    );
    if (
      response.status !== 200 ||
      !response.text().includes('account.jsp?account=' + p.ACCOUNTNO + '&action=tx')
    )
      throw Error('Tax account unavailable');
    const $ = tools.cheerio.load(response.text());
    if (name === 'summary') {
      const values = $('#taxAccountSummary fieldset')
        .toArray()
        .map((el) => clean($(el).text()));
      if (!values.includes(id) || !values.includes(clean(p.SITUS)) || !values.includes(p.ACCOUNTNO))
        throw Error('Treasurer parcel mismatch');
    } else if (!$('table.account.stripe tbody tr').length) throw Error('No tax transactions');
    await tools.capture.save(name, response);
  }
  if (!/^\d+$/.test(p.AREAID)) throw Error('Missing tax area');
  const members = await layer(
    'districts',
    'Tax_Area_Auths_030624/FeatureServer/20',
    'TAXDISTRICT',
    p.AREAID,
  );
  const codes = [...new Set(members.map((m) => m.TAXINGAUTHORITY))].sort();
  if (!codes.every((c) => /^\d+$/.test(c))) throw Error('Unexpected taxing authority');
  const info = await tools.http.request({
    url: base + 'Auth_Group/FeatureServer/13/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["TAXAUTHORITY IN ('" + codes.join("','") + "')"],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (
    info.status !== 200 ||
    info.json().features?.length !== codes.length ||
    info.json().exceededTransferLimit
  )
    throw Error('Missing tax authority names');
  await tools.capture.save('authorities', info);
}
