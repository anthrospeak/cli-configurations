// ALTID is the hyphenated county map number used by the parcel seeds.
const pin = (id) =>
  typeof id === 'string' &&
  id.length <= 32 &&
  /^[A-Z0-9]+(?:[. -][A-Z0-9]+)*-[A-Z0-9]+(?:[. -][A-Z0-9]+)*$/.test(id);
const fields =
  'ALTID,PARID,ParcelNumber,PHYSICALADDRESS,PHYSICALCITY,PHYSICALZIP,UNIT,ADRNO,ADRSTR,LEGAL1,LEGAL2,LEGAL3,SUBLOT,SUBDIVISION,ZONING,PROPERTYTYPE,LEGALACRES,LANDWIDTH,LANDDEPTH,TOTALCARDS,YEARBUILT,EFFECTIVEYEAR,STORYHEIGHT,VALUEYEAR,TAXMARKETVALUE,TOTALEXEMPTIONS,TOTALTAXABLEVALUE,DEFERREDVALUE,FINALFULLLANDVALUE,FINALFULLBUILDINGVALUE,F2025_Assessed_Value,F2026_Assessed_Value,SALEBOOK,SALEPAGE,SALEDATE'.split(
    ',',
  );
function query(id) {
  return {
    method: 'GET',
    url: 'https://services7.arcgis.com/RLKshC6KfXm2kCVy/arcgis/rest/services/RevalParcelValues2526/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["ALTID='" + id + "'"],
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
    a?.ALTID === id &&
    typeof a.PARID === 'string' &&
    /^\d{6}$/.test(a.PARID) &&
    (a.ParcelNumber === a.PARID ||
      (a.ParcelNumber == null &&
        a.F2025_Assessed_Value == null &&
        a.F2026_Assessed_Value == null)) &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !pin(input[keys[0]]) ||
    Object.keys(params || {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request(query(id));
  if (response.status !== 200) throw Error('REVAL_HTTP_ERROR');
  if (!exact(response.json(), id)) throw Error('EXPECTED_ONE_ONSLOW_PARCEL');
  await tools.capture.save('parcel', response);
}
