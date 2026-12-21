const api = 'https://portal.edcgov.us/api/parcel/routes/v2/'

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params || {}).length || typeof input.parcel_id !== 'string' ||
      !/^\d{9}$/.test(input.parcel_id) || /^0+$/.test(input.parcel_id))
    throw Error('Expected only a nine-digit El Dorado parcel_id string')

  // Standard secured assessment only. The assessor returns its own legacy
  // mainframe key for the historical report. Never guess that key.
  const assessment = input.parcel_id + '000'
  const index = await tools.http.request({
    url: api + 'assessmentnumber', method: 'GET', multiValueQueryString: { searchValue: [assessment] },
  })
  if (index.status !== 200) throw Error('Assessor lookup HTTP ' + index.status)
  const record = index.json()
  if (record.NullInfo || record.ErrorMessage || record.ResultsList ||
      record.PropInfoLink !== 'https://common1.mptsweb.com/mbap/eldorado/asr/asrmain/' + assessment ||
      typeof record.MainframeApnSecured !== 'string' || !/^2\d{11}$/.test(record.MainframeApnSecured))
    throw Error('Missing, ambiguous or conflicting secured parcel')
  const report = await tools.http.request({
    url: api + 'getreport', method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record),
  })
  if (report.status !== 200 || report.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Historical secured report unavailable, HTTP ' + report.status)
  await tools.capture.save('assessment', index)
  await tools.capture.save('history', report)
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
