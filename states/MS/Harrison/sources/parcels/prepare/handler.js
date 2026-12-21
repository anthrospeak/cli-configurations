// Mississippi's copy of Harrison County Approved Parcels. Only PHYSADDR is situs.
const isPin = (id) =>
  typeof id === 'string' && /^\d{4}[A-Z]?-\d{2}-\d{3}\.\d{3}$/.test(id);
const columns = ['parcelid', 'physaddr', 'secttownra', 'the_geom'];
function request(id) {
  return {
    method: 'GET',
    url: 'https://data.mmcp.ms.gov/resource/quj8-9rcw.json',
    multiValueQueryString: {
      $select: [columns.join(',')],
      parcelid: [id],
      $limit: ['2'],
    },
  };
}

function exact(rows, id) {
  return (
    Array.isArray(rows) &&
    rows.length === 1 &&
    rows[0]?.parcelid === id &&
    Object.keys(rows[0]).every((key) => columns.includes(key))
  );
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !isPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request(request(id));
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status);
  if (!exact(response.json(), id)) throw Error('EXPECTED_ONE_EXACT_PARCEL');
  await tools.capture.save('parcels', response);
}
