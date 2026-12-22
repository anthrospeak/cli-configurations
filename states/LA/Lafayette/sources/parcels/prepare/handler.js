// LCG's parcel view carries the assessor's location separately from correspondence fields.
const fields =
  'Assmt_Num,Parcel_Status,Property_Type,Property_Location,Property_Description,Subdivision,Land_Use_Desc,Bld_Type_Descr,Section_Township_Range,StatedArea,StatedAr_1,Tot_Assessed_Value,Tot_Exempt,Tot_Homestead,Tot_Taxable_Value,Value_Objects'.split(
    ',',
  );
const isPin = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{7}$/.test(id);
function request(id) {
  return {
    url: 'https://services.arcgis.com/fOr4AY8t0ujnJsua/arcgis/rest/services/dbo_Parcels_with_CAMA_Data_View/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["Assmt_Num='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.Assmt_Num === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
function selector(input, params) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !isPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  return id;
}

export async function fetch({ input, params, tools }) {
  const id = selector(input, params);
  const response = await tools.http.request(request(id));
  if (response.status !== 200 || !exact(response.json(), id))
    throw Error('INVALID_LAFAYETTE_PARCEL');
  await tools.capture.save('parcels', response);
}
