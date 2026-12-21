// Polk County GIS, item 35b3159914344abfb768adaa5fbb2e71 (draft).
// One ORCATS account and its own related tables. All requests use the
// original selector. Do not follow map lots or enrich from other accounts.
const base =
  'https://services3.arcgis.com/FWPuekGF3cDrH7Fx/arcgis/rest/services/SalemTaxlots/FeatureServer/';
const layers = {
  account: [
    0,
    'County,PrimAccNum,Account_ID,ORTaxlot,SiteAddNam,SiteAddCty,SiteZip,PrpClsDsc,Dwelling,Acct_Acres,Acct_SqFt,AstLndVal,AstImpVal,AstValue',
    2,
  ],
  values: [5, 'ACCOUNT_ID,YEAR,CODE_AREA,VALUE_SOURCE,VALUE_ID,TAXABLE_AV', 1000],
  situs: [
    4,
    'ACCOUNT_ID,YEAR,HOUSE_NUMBER,STREET_NAME,STREET_TYPE,PRE_DIRECTION,DIRECTION,UNIT_NUMBER,CITY,STATE,ZIP',
    200,
  ],
  legal: [3, 'ACCOUNT_ID,SUBDIVISION,BLOCK,LOT', 50],
  improvements: [1, 'ACCOUNT_ID,YEAR,IMPR_ID,STAT_CLASS_DESC,YEAR_BUILT,EFFECTIVE_YEAR_BUILT', 500],
};
const required = Object.keys(layers);
const valid = (id) => typeof id === 'string' && /^[0-9]{1,12}$/.test(id) && !/^0+$/.test(id);
function request(name, id) {
  const [index, fields, limit] = layers[name];
  return {
    url: base + index + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [index === 0 ? "PrimAccNum='" + id + "'" : 'ACCOUNT_ID=' + id],
      outFields: [fields],
      returnGeometry: [index === 0 ? 'true' : 'false'],
      ...(index === 0 ? { outSR: ['4326'] } : {}),
      resultRecordCount: [String(limit)],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, fields, limit] = layers[name];
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > limit ||
    (name === 'account' && data.features.length !== 1)
  )
    return false;
  const keys = fields.split(',').sort().join();
  return data.features.every((f) => {
    const a = f?.attributes;
    if (!a || Object.keys(a).sort().join() !== keys) return false;
    if (
      name === 'account' &&
      (a.County !== 27 ||
        a.PrimAccNum !== id ||
        typeof a.ORTaxlot !== 'string' ||
        !/^27[0-9A-Z.-]+$/.test(a.ORTaxlot))
    )
      return false;
    const numeric = name === 'account' ? a.Account_ID : a.ACCOUNT_ID;
    return Number.isSafeInteger(numeric) && String(numeric) === id.replace(/^0+/, '');
  });
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_ACCOUNT');
  const id = input[keys[0]];
  for (const name of required) {
    const reply = await tools.http.request(request(name, id));
    if (reply.status !== 200 || !exact(name, reply.json(), id))
      throw Error('INVALID_ACCOUNT_RESPONSE');
    await tools.capture.save(name, reply);
  }
}
