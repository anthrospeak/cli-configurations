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
  // A dated NED report is reproducible after it rotates off the county index.
  // Without one, search the most recent weekly report only.
  const pattern =
    /^\/files\/sharedassets\/public\/v\/\d+\/departments\/treasure-and-public-trustee\/documents\/reports\/public-trustee-reports\/\d{4}\/ned\/\d{4}\.\d\d\.\d\d-ned-filed\.pdf$/;
  const host = 'https://www.weld.gov';
  let url = input.report_url;
  if (!url) {
    const page = await tools.http.get(
      host + '/Government/Departments/Treasurer-Public-Trustee/Public-Trustee/Foreclosure-Reports',
    );
    if (page.status !== 200) throw Error('Trustee reports unavailable');
    const $ = tools.cheerio.load(page.text());
    const href = $('a[href]')
      .toArray()
      .map((a) => $(a).attr('href'))
      .find((h) => pattern.test(h));
    if (!href) throw Error('No Election and Demand report');
    url = host + href;
  }
  if (!url.startsWith(host) || !pattern.test(url.slice(host.length)))
    throw Error('Expected a Weld Election and Demand report URL');
  const number = input.instrument_number;
  if (number != null && (typeof number !== 'string' || !/^\d+$/.test(number)))
    throw Error('Expected trust deed reception as text');
  const pdf = await tools.http.get(url);
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing trustee PDF');
  await tools.capture.save('notice-' + (number ?? 'match'), pdf);
}
