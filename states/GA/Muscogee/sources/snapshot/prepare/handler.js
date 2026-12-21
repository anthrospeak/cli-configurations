const isPin = (id) =>
  typeof id === 'string' && /^(?!000 000 000$)\d{3} \d{3} \d{3}$/.test(id);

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

// RealEstateDataset.com U.S. Property Records, 2026-12. CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// The publisher removes the two delimiters from Muscogee's 3-3-3 TaxPIN.
// Only format the lookup key. Keep the original selector and returned APN.
const dataset = 'realestatedataset/us-property-records';
function request(id) {
  return {
    url: 'https://datasets-server.huggingface.co/filter',
    method: 'GET',
    multiValueQueryString: {
      dataset: [dataset],
      config: ['default'],
      split: ['train'],
      where: [
        `"county_fips"='13215' AND "parcel_apn"='${id.replaceAll(' ', '')}'`,
      ],
      length: ['2'],
    },
  };
}

export async function fetch({ input, params, tools }) {
  const id = selector(input, params);
  const response = await tools.http.request(request(id));
  if (response.status !== 200) throw Error('Snapshot HTTP ' + response.status);
  const data = response.json(),
    row = data?.rows?.[0],
    a = row?.row;
  if (
    data?.error ||
    data?.num_rows_total !== 1 ||
    !Array.isArray(data.rows) ||
    data.rows.length !== 1 ||
    !Array.isArray(row?.truncated_cells) ||
    row.truncated_cells.length ||
    a?.county_fips !== '13215' ||
    a.state !== 'GA' ||
    a.parcel_apn !== id.replaceAll(' ', '')
  )
    throw Error('INVALID_SNAPSHOT');
  await tools.capture.save('record', response);
}
