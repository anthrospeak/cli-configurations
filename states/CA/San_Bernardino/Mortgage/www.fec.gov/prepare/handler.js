// The FEC archive has no county deed index. A public MUR PDF and its
// one-based exhibit page locate the scan. No recorder or collateral hints.
export async function fetch({ input, params, tools }) {
  const id = /^([1-9]\d{0,5}):([1-9]\d{0,2}|1000)$/.exec(input.request_identifier)
  if (!id || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Provide only a MUR:page identifier')
  const response = await tools.http.get('https://www.fec.gov/files/legal/murs/' + id[1] + '.pdf')
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Public MUR PDF unavailable: HTTP ' + response.status)
  await tools.capture.save('exhibit-page-' + id[2], response)
}
