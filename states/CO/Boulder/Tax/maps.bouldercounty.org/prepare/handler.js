const root = 'https://maps.bouldercounty.org/arcgis/rest/services/CamaView/';
const parcelFields =
  'OBJECTID,sub,Township,Range,Block,Lot,AccountNo,ParcelNo,LegalDscr,AccountType,StreetNum,PropertyAddress,EstLandSqft,EstLandAcres,Latitude,Longitude,Section_,str_num,str_pfx,str,str_sfx,str_unit,city';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (x) => clean(x).toUpperCase();
function parcelRecord(rows, id) {
  if (
    rows.length !== 1 ||
    rows[0].ParcelNo !== id ||
    !/^(?!0{12})\d{12}$/.test(id) ||
    !/^[RM]\d{7}$/.test(rows[0].AccountNo)
  )
    throw Error('Missing, ambiguous or mismatched parcel or account');
  return rows[0];
}
function rowsOf(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete CamaView response');
  return data.features.map((f) => f.attributes);
}
function endpoint(view) {
  return root + view + '/MapServer/' + (view.startsWith('PropSearch_') ? '1' : '0') + '/query';
}
function selector(view, id, account) {
  return ['PropSearch_VALUE_CHANGE', 'PropSearch_TAXES'].includes(view)
    ? "Accountno='" + account + "'"
    : "ParcelNo='" + id + "'";
}
function checkRows(rows, p, view) {
  for (const row of rows) {
    if (['PropSearch_VALUE_CHANGE', 'PropSearch_TAXES'].includes(view)) {
      if (clean(row.Accountno) !== p.AccountNo) throw Error('Account conflict');
    } else if (
      row.ParcelNo !== p.ParcelNo ||
      row.AccountNo !== p.AccountNo ||
      upper(row.PropertyAddress) !== upper(p.PropertyAddress) ||
      (row.AccountType && upper(row.AccountType) !== upper(p.AccountType))
    )
      throw Error('Parcel, account, class or situs conflict');
  }
}

const views = {
  values: 'PropSearch_VALUES',
  prior: 'ParcelValueView',
  history: 'PropSearch_VALUE_CHANGE',
  authorities: 'PropSearch_TAXES',
};

export async function fetch({ input, params = {}, tools }) {
  if (
    Object.keys(params).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0{12})\d{12}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 12-digit parcel_id string');
  const id = input.parcel_id;
  async function query(name, view, where, fields = '*') {
    const response = await tools.http.request({
      method: 'GET',
      url: endpoint(view),
      multiValueQueryString: {
        where: [where],
        outFields: [fields],
        returnGeometry: ['false'],
        f: ['json'],
      },
    });
    if (response.status !== 200) throw Error('CamaView HTTP ' + response.status);
    const rows = rowsOf(response.json());
    await tools.capture.save(name, response);
    return rows;
  }
  const p = parcelRecord(
    await query('parcel', 'ParcelPropertyView', selector('ParcelPropertyView', id), parcelFields),
    id,
  );
  for (const [name, view] of Object.entries(views)) {
    const rows = await query(name, view, selector(view, id, p.AccountNo));
    checkRows(rows, p, view);
  }
}
