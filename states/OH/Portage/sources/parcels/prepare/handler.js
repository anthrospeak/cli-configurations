// Ohio Geographically Referenced Information Program (OGRIP), statewide public view.
const url =
  'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query';
const fields =
  'County,LocalParcelID,StateParcelID,StateLUC,SitusAddressAll,LandArea,CurrentTo,Shape__Area';
const validPin = (id) =>
  typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{2}-\d{3}(?:-\d{3})?$/.test(id) && !/^[0-]+$/.test(id);
const query = (id) => ({
  where: ["County='Portage' AND LocalParcelID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['32'],
  f: ['json'],
});

// A parcel may be divided into multiple polygons. Require the same facts on every part.
function validResponse(data, id) {
  const rows = data?.features;
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    data?.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 32
  )
    return false;
  const first = rows[0]?.attributes;
  if (
    first?.County !== 'Portage' ||
    first.LocalParcelID !== id ||
    first.StateParcelID !== '39133-' + id
  )
    return false;
  const keys = fields.split(',');
  return rows.every((row) => {
    const a = row?.attributes;
    return (
      a &&
      Object.keys(a).length === keys.length &&
      keys.every((key) => Object.hasOwn(a, key) && (key === 'Shape__Area' || a[key] === first[key]))
    );
  });
}

export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !validPin(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200 || !validResponse(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcels', response);
}
