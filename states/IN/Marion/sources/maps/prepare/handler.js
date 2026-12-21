export const config = { timeoutMs: 120000 };

async function acquireParcel({ input, tools }) {
  if (!input || Object.keys(input).length !== 1 || typeof input.parcel_id !== 'string' ||
      !/^(?!0000000)\d{7}$/.test(input.parcel_id)) {
    throw Error('Expected only parcel_id, the seven-digit Marion County parcel number');
  }
  // These are the assessor's desktop downloads for a single local parcel.
  const home = 'https://maps.indy.gov/AssessorPropertyCards/';
  async function download(name, kind) {
    const url = home + 'handler/proxy.ashx?https://maps.indy.gov/AssessorPropertyCards.Reports.Service/Service.svc/' + kind + '/' + input.parcel_id;
    const pdf = await tools.http.request({ url, headers: { Referer: home } });
    if (pdf.status !== 200 || pdf.type !== 'application/pdf') throw Error('Missing ' + kind + ' PDF, HTTP ' + pdf.status);
    await tools.capture.save(name, pdf);
  }
  await download('report', 'PropertyCard');
  await download('history', 'TaxHistoryReport');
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
