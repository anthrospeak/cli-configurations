const cardURL = 'https://parcelsearch.arapahoegov.com/PPINum.aspx';
const gisURL =
  'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const street = (v) => clean(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');

export async function fetch({ input, tools }) {
  const id =
    input.parcel_id ??
    input.parcel?.parcel_identifier ??
    input.request_identifier ??
    input.source_identifier;
  if (
    typeof id !== 'string' ||
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
    [input.request_identifier, input.parcel?.parcel_identifier, input.source_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    (input.state && clean(input.state) !== 'CO') ||
    (input.county && clean(input.county) !== 'ARAPAHOE')
  )
    throw Error('Expected a single Arapahoe AIN');
  async function get(url, fields = {}) {
    const multiValueQueryString = {};
    for (const key of Object.keys(fields)) multiValueQueryString[key] = [fields[key]];
    const r = await tools.http.request({ url, method: 'GET', multiValueQueryString });
    if (r.status !== 200) throw Error(url + ' HTTP ' + r.status);
    return r;
  }
  const card = await get(cardURL, { PPINum: id });
  const $ = tools.cheerio.load(card.text());
  const field = (k) => clean($('#ucParcelHeader_lbl' + k + 'Txt').text());
  const pin = field('Pin'),
    site = street(field('SitusAddress')),
    city = field('SitusCity');
  if (
    field('Ain') !== id ||
    !/^03\d{7}$/.test(pin) ||
    !/^\d+[A-Z]? [A-Z0-9 #.'-]+$/.test(site) ||
    !city
  )
    throw Error('Assessor parcel missing or ambiguous');
  if (
    (input.situs_address && street(input.situs_address) !== site) ||
    (input.situs_city && clean(input.situs_city) !== city) ||
    (input.pin != null && pin !== input.pin)
  )
    throw Error('Situs conflict');
  await tools.capture.save('card', card);
  // Keep the unit in the GIS lookup. Arapahoe writes e.g. 'Ste' on the card and '#' on bills.

  const gisStreet = field('SitusAddress').replace(/'/g, "''");
  const gis = await get(gisURL, {
    where: "countyFips='005' AND UPPER(situsAdd)='" + gisStreet + "'",
    outFields: 'parcel_id,countyFips,situsAdd,sitAddCty,sitAddZip,subName,zoningCode,landUseDsc',
    returnGeometry: 'false',
    outSR: '4326',
    f: 'json',
  });
  const rows = gis.json();
  const row = rows.features?.[0]?.attributes;
  if (
    rows.error ||
    rows.exceededTransferLimit ||
    rows.features?.length !== 1 ||
    row?.parcel_id !== id ||
    row.countyFips !== '005' ||
    street(row.situsAdd) !== site ||
    clean(row.sitAddCty) !== city
  )
    throw Error('Arapahoe GIS parcel/situs mismatch');
  await tools.capture.save('gis', gis);

  if (city !== 'AURORA') throw Error('Only Aurora city permits supported');
  const address = site.replace(/'/g, "''");
  const r = await get(
    'https://ags.auroragov.org/aurora/rest/services/OpenData/MapServer/44/query',
    {
      where: "Address IN ('" + address + "','" + address + " ')",
      outFields: '*',
      returnGeometry: 'false',
      f: 'json',
    },
  );
  const permits = r.json();
  if (
    permits.error ||
    permits.exceededTransferLimit ||
    !permits.features?.length ||
    permits.features.some((f) => street(f.attributes.Address) !== site)
  )
    throw Error('No complete permit result at this situs');
  if (
    input.permit_number != null &&
    !permits.features.some((f) => f.attributes.Permit_ === input.permit_number)
  )
    throw Error('Unknown permit at situs');
  await tools.capture.save('permits', r);
}
