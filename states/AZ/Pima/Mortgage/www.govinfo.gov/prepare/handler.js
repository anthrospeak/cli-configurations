// GovInfo indexes orders by case. Supply the order and Pima Recorder docket/page.
// The transform checks that the order identifies this exact security instrument.
function record(row) {
  const instrument = String(row.instrument_number ?? row.request_identifier ?? '').replace(/^04019:/, '')
  if (!/^\d{1,5}\/\d{1,5}$/.test(instrument)) throw Error('Expected Pima recorder docket/page')
  if (row.request_identifier && row.request_identifier.replace(/^04019:/, '') !== instrument) {
    throw Error('Conflicting recorder identifiers')
  }
  if (!/^USCOURTS-azb-\d+_\d{2}-(bk|ap)-\d+-\d+$/.test(row.document_id)) {
    throw Error('Expected a GovInfo Arizona bankruptcy court document ID')
  }
  return {
    document_id: row.document_id,
    instrument_number: instrument,
    request_identifier: '04019:' + instrument,
  }
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply rows with document_id and instrument_number')
  return params.rows.map(record)
}

export async function fetch({ input, tools }) {
  const { document_id, instrument_number } = record(input)
  const pkg = document_id.replace(/-\d+$/, '')
  const response = await tools.http.get(
    'https://www.govinfo.gov/content/pkg/' + pkg + '/pdf/' + document_id + '.pdf',
  )
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Expected GovInfo court PDF, HTTP ' + response.status)
  }
  await tools.capture.save('order-' + instrument_number.replace('/', '-'), response)
}
