// GovInfo orders are indexed by court document ID, not a Pima recording date.
export async function fetch({ input, tools }) {
  const id = input.document_id ?? input.request_identifier
  if (
    Object.keys(input).length !== 1 ||
    typeof id !== 'string' ||
    !/^USCOURTS-azb-\d+_\d{2}-(bk|ap)-\d+-\d+$/.test(id)
  )
    throw Error('Expected only a GovInfo Arizona bankruptcy court document ID')
  const pkg = id.replace(/-\d+$/, '')
  const response = await tools.http.get(
    'https://www.govinfo.gov/content/pkg/' + pkg + '/pdf/' + id + '.pdf',
  )
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Expected GovInfo court PDF, HTTP ' + response.status)
  await tools.capture.save('order', response)
}
