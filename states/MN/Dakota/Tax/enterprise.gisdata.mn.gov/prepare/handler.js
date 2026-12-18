const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
function where(id) {
  return "co_code='27037' AND county_pin='" + id + "'";
}
function identifier(r) {
  if (
    r.co_code !== '27037' ||
    r.co_name !== 'Dakota' ||
    r.state_code !== 'MN' ||
    r.state_pin !== '27037-' + r.county_pin
  )
    throw Error('Dakota geography or state PIN mismatch');
  return r.county_pin;
}

function parcelQuery(id) {
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw Error('Expected 12 digit Dakota parcel ID');
  return { where: [where(id)], outFields: ['*'], returnGeometry: ['false'], f: ['json'] };
}
function getRow(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel feature');
  return data.features[0].attributes;
}

export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted');
  async function request(name, query) {
    const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString: query });
    if (reply.status !== 200) throw Error('Parcel query HTTP ' + reply.status);
    const data = reply.json();
    if (data.error || data.exceededTransferLimit) throw Error('Incomplete query');
    await tools.capture.save(name, reply);
    return data;
  }
  const row = getRow(await request('parcel', parcelQuery(input.parcel_id)));
  if (identifier(row) !== input.parcel_id) throw Error('Returned PIN differs');
}
