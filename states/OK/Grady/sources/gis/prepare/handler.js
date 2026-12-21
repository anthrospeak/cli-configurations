// Assessor-linked Grady County GIS. Layer 15 defines both 1:N relations
// on the exact, formatted Parcel_ID, named Parcel_Number in the tables.
const service =
  'https://www.efsedge.com/arcgisportalb/sharing/servers/77f78b4617014bc19ea67add010d82d6/rest/services/Grady_OK/Grady_OK_Vector/MapServer/';
const p = 'Grady_OK.DBO.Parcels.';
const g = 'Grady_OK.DBO.GIS_Out.';
const fields = {
  parcel: [
    p + 'Parcel_ID',
    p + 'GIS_Acres',
    p + 'Physical_Address',
    ...'COUNTYFIPS PARCELID PARCELLGL ADRNUM PREDIR PSTRNAM PSTRTYPE PSUFDIR ADRCITY ADRLABEL ADRZIP5 SUBDIV STR LOT BLOCK ASSESSVAL IMPVALUE LANDVALUE TOTALVALUE'
      .split(' ')
      .map((k) => g + k),
  ],
  sections: [
    'Parcel_Number',
    'Structure_Type',
    'Section_Type',
    'Year_Built',
    'Design_Type',
    'Roof_Type',
  ],
  deeds: ['Parcel_Number', 'Sale_Date', 'File_Date', 'Book', 'Page', 'Deed_Type_ID'],
};
const layers = { parcel: 15, sections: 61, deeds: 60 };
const valid = (id) =>
  typeof id === 'string' &&
  /^[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]-[A-Z0-9]{3}-[A-Z0-9]{2}$/.test(id) &&
  /[1-9A-Z]/.test(id);
function request(name, id) {
  const parcel = name === 'parcel';
  return {
    method: 'GET',
    url: service + layers[name] + '/query',
    multiValueQueryString: {
      f: ['json'],
      where: [(parcel ? p + 'Parcel_ID' : 'Parcel_Number') + "='" + id + "'"],
      outFields: [fields[name].join(',')],
      returnGeometry: [String(parcel)],
      ...(parcel ? { outSR: ['4326'] } : {}),
      resultRecordCount: [parcel ? '2' : '200'],
    },
  };
}
function complete(name, d, id) {
  const parcel = name === 'parcel';
  if (
    !d ||
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    (parcel
      ? d.features.length !== 1 ||
        d.geometryType !== 'esriGeometryPolygon' ||
        d.spatialReference?.wkid !== 4326
      : d.features.length >= 200)
  )
    return false;
  return d.features.every((row) => {
    const a = row?.attributes;
    return (
      a &&
      Object.keys(a).length === fields[name].length &&
      fields[name].every((k) => Object.hasOwn(a, k)) &&
      (parcel
        ? a[p + 'Parcel_ID'] === id && a[g + 'PARCELID'] === id && a[g + 'COUNTYFIPS'] === '40051'
        : a.Parcel_Number === id)
    );
  });
}
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id ?? input?.request_identifier;
  if (!valid(id) || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected one Grady parcel identifier');
  for (const name of Object.keys(layers)) {
    const response = await tools.http.request(request(name, id));
    if (response.status !== 200) throw Error('GIS request failed: ' + name);
    if (!complete(name, response.json(), id))
      throw Error('Incomplete or conflicting GIS result: ' + name);
    await tools.capture.save(name, response);
  }
}
