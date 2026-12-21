const url = 'https://www.dawsoncountyga.gov/DocumentCenter/View/505/2023-Undeliverable-Notices-PDF';
const validId = id => typeof id === 'string' && /^(?!0+$)(?:[A-Z]\d{2}|\d{3}[A-Z]?)(?:\d{3}){1,3}$/.test(id);
// This report is a scan. Validate its identity and select the row during offline OCR.
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!validId(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only a compact Dawson parcel_id string');
  const response = await tools.http.request({ url });
  if (response.status !== 200 || response.body.length !== 3632564)
    throw Error('Expected the complete Dawson 2023 assessment scan, HTTP ' + response.status);
  await tools.capture.save('notices-' + id.toLowerCase(), response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
