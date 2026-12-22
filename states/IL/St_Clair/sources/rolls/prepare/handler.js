const layers = {
  roll2022: 'Historical_parcels_222324/MapServer/2',
  roll2023: 'Historical_parcels_222324/MapServer/1',
  roll2024: 'Historical_parcels_222324/MapServer/0',
};
const fields =
  'parcel_number,parcelid,sitenum,sitepref,sitename,sitetype,sitesuff,siteunit,sitecity,sitest,sitezip,siteadr1,siteadr2,legal1,legal2,legal3,legal4,subdiv,paryear,landval,bldgval,farmhome,farmland,farmdwel,farmbldg,totamt';

const valid = (id) => typeof id === 'string' && /^(?!0{11}$)\d{11}$/.test(id);
function request(name, id) {
  return {
    method: 'GET',
    url:
      'https://arcgispublicmap.co.st-clair.il.us/server/rest/services/' + layers[name] + '/query',
    multiValueQueryString: {
      where: ["parcel_number='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > 1
  )
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      a.parcelid === id.replace(/^(..)(..)(.)(...)(...)$/, '$1-$2.$3-$4-$5') &&
      name === 'roll' + a.paryear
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
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  for (const name of Object.keys(layers)) {
    const response = await tools.http.request(request(name, id));
    if (response.status !== 200 || !exact(name, response.json(), id))
      throw Error('INVALID_LAYER_RESPONSE');
    await tools.capture.save(name, response);
  }
}
