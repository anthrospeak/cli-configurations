// RealEstateDataset.com, U.S. Property Records, December 2026. CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Use the publisher's APN verbatim. Augusta GIS PINs use a different format.
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_SELECTOR');
  const id = input[keys[0]];
  if (typeof id !== 'string' || !/^(?!0{10}$)\d{10}$/.test(id))
    throw Error('INVALID_RICHMOND_APN');

  // Two rows suffice to detect ambiguity in this partial index.
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://datasets-server.huggingface.co/filter',
    multiValueQueryString: {
      dataset: ['realestatedataset/us-property-records'],
      config: ['default'],
      split: ['train'],
      where: [`"county_fips"='13245' AND "parcel_apn"='${id}'`],
      length: ['2'],
    },
  });
  if (response.status !== 200) throw Error('SNAPSHOT_HTTP_' + response.status);
  await tools.capture.save('record', response);
}
