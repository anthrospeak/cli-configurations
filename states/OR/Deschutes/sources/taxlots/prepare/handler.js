// Deschutes County Assessor, Taxlots. One service-level query, each table
// projected independently on the original map/tax lot. No party or mailing fields.
const source = 'taxlots';
const url =
  'https://services1.arcgis.com/znO8Hz1SuVVohYhZ/arcgis/rest/services/Taxlots/FeatureServer/query';
const projection = [
  [0, 'TAXLOT,TOWNSHIP,RANGE,SECTION'],
  [
    1,
    'TaxLot,Address,House_Number,Direction,Street_Name,Street_Type,Unit_Number,City,State,Zip,Subdivision,Block,Lot',
  ],
  [3, 'Taxlot,Land_Size_Acres,Stat_Class_Desc_1,Year_Built_1,Stat_Class_Desc_2,Year_Built_2'],
  [7, 'Taxlot,RMV_Land,RMV_Impr,RMV_Total,AV_Total'],
  [8, 'Taxlot,Book_Page_1,Sales_Date_1,Book_Page_2,Sales_Date_2'],
];
const valid = (id) => typeof id === 'string' && /^[0-9A-Z]{13}$/.test(id);
function request(id) {
  const defs = projection.map(([layerId, outFields]) => ({
    layerId,
    where: outFields.split(',')[0] + "='" + id + "'",
    outFields,
  }));
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      f: ['json'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      layerDefs: [JSON.stringify(defs)],
    },
  };
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.layers) ||
    data.layers.length !== projection.length
  )
    return false;
  return projection.every(([layerId, fields], index) => {
    const layer = data.layers[index];
    if (
      layer?.id !== layerId ||
      layer.error ||
      layer.exceededTransferLimit ||
      !Array.isArray(layer.features) ||
      layer.features.length > 1
    )
      return false;
    if (!layer.features.length) return layerId !== 0;
    const a = layer.features[0]?.attributes;
    const keys = fields.split(',');
    return (
      a?.[keys[0]] === id &&
      Object.keys(a).length === keys.length &&
      keys.every((k) => Object.hasOwn(a, k))
    );
  });
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_TAXLOT');
  const id = input[keys[0]];
  const reply = await tools.http.request(request(id));
  if (reply.status !== 200 || !exact(reply.json(), id)) throw Error('INVALID_TAXLOT_RESPONSE');
  await tools.capture.save(source, reply);
}
