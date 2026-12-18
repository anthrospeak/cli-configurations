const url = 'https://www.dawsoncountyga.gov/DocumentCenter/View/505/2023-Undeliverable-Notices-PDF';
const validId = id => typeof id === 'string' && /^(?!0+$)(?:[A-Z]\d{2}|\d{3}[A-Z]?)(?:\d{3}){1,3}$/.test(id);
// This report is a scan. Validate its identity and select the row during offline OCR.
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!validId(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only a compact Dawson parcel_id string');
  const response = await tools.http.request({ url });
  if (response.status !== 200 || response.body.length !== 3632564)
    throw Error('Expected the complete Dawson 2023 assessment scan, HTTP ' + response.status);
  await tools.capture.save('notices-' + id.toLowerCase(), response);
}
