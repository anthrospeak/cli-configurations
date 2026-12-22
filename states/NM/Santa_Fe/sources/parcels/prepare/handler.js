// City of Santa Fe, Santa Fe County Land Parcels (April 15, 2025).
// The UPC is a 19-character parcel key. Parcel_Num is a separate account number.
const fields =
  'UPC,Active_Sta,Situs_Line,Situs_Li_1,Situs_Li_2,Situs_City,Situs_Stat,Situs_Zip,Situs_Coun,Legal_Text,Acreage,Subdiv_Nam,Subdiv_Blo,Subdiv_Lot,Township,Range,Section';
const valid = (id) => typeof id === 'string' && /^(?!0{19}$)\d{19}$/.test(id);
function request(id) {
  return {
    method: 'GET',
    url: 'https://services7.arcgis.com/p0Gk2nDbPs7KEqSZ/arcgis/rest/services/SFC_Parcels_20250415/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["UPC='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > 1
  )
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.UPC === id &&
      Object.keys(a).length === fields.split(',').length &&
      fields
        .split(',')
        .every((k) => Object.hasOwn(a, k) && (a[k] === null || typeof a[k] === 'string'))
    );
  });
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request(request(id));
  if (response.status !== 200 || !exact(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcel', response);
}
