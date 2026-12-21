const valid = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
// Wright County GIS. Omit owner, taxpayer and mailing fields. MapIt provides
// no verified parcel-level allocation for transaction prices.
const layers = {
  parcels: [
    'Parcels_Wright_County/FeatureServer/0',
    'PID',
    'PID,County,County_Code,SYS_DATE,PHYSADDR,PHYSCITY,PHYSZIP,TDTDNM,LEGAL,PLDESC,APTOWN,APRANG,BLOCKNBR,LOTNBR,TPCLS1_DSC,PAR_LUC,YR_BUILT,CalculatedArea,TPYEAR,ASMT_YR,EMV,HMST_DSC1,SALE_DATE',
  ],
};
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url: 'https://services2.arcgis.com/CiQCvRGImIxsaFnM/arcgis/rest/services/' + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['SALEDT ASC,INSTRTYP ASC'] }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      (name !== 'parcels' || (a.County_Code === '27171' && a.County === 'WRIGHT_COUNTY'))
    );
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
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]],
    name = 'parcels';
  const reply = await tools.http.request(request(name, id));
  if (reply.status !== 200 || !exact(name, reply.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
