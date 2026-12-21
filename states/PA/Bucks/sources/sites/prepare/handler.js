// Bucks County GIS. Noncommercial use only. No resale.
// https://dataportal-bucksgis.opendata.arcgis.com/
const layers = {
  sites: [
    'Site_Address_Points',
    'ParcelID',
    'ParcelID,Country,State,County,Full_Addr,Add_Number,AddNum_Pre,AddNum_Suf,St_PreMod,St_PreDir,St_PreTyp,St_PreSep,St_Name,St_PosTyp,St_PosDir,St_PosMod,Unit,Building,Floor,Room,Seat,Addtl_Loc,Post_Comm,Post_Code,Post_Code4,Inc_Muni,Long,Lat,Effective,Expire',
  ],
};
function valid(id) {
  return (
    typeof id === 'string' &&
    /^(?!00-000-000$)\d{2}-\d{3}[A-Z]?-[0-9]{3}[A-Z0-9.-]{0,18}$/.test(id) &&
    !/[-.]$|[-.]{2}/.test(id)
  );
}
function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://services3.arcgis.com/SP47Tddf7RK32lBU/arcgis/rest/services/Bucks_County_' +
      layer +
      '/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, key, fields] = layers[name];
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
  );
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request(request('sites', id));
  if (response.status !== 200) throw Error('GIS_HTTP_ERROR');
  if (!exact('sites', response.json(), id)) throw Error('INVALID_GIS_RESPONSE');
  await tools.capture.save('sites', response);
}
