// Secondary source for recorder-stamped copies of deeds filed as public FEC
// exhibits. A MUR file number is not a recorder instrument or a parcel ID.
function exhibit(row) {
  const instrument = row.instrument_number ?? row.request_identifier
  if (
    !/^\d{11}$/.test(instrument) ||
    !/^[1-9]\d{0,5}$/.test(row.mur) ||
    !Number.isInteger(row.page) ||
    row.page < 1 ||
    row.page > 1000
  ) {
    throw Error(
      'Supply an eleven-digit county instrument number, MUR file number and one-based exhibit page',
    )
  }
  return { request_identifier: String(instrument), mur: String(row.mur), page: row.page }
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply params.rows of identified public deed exhibits')
  return params.rows.map(exhibit)
}

export async function fetch({ input, tools }) {
  const { request_identifier, mur, page } = exhibit(input)
  const response = await tools.http.get('https://www.fec.gov/files/legal/murs/' + mur + '.pdf')
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-') {
    throw Error('Public MUR PDF unavailable')
  }
  // The transform must match the recorder stamp on this page before emitting anything.
  await tools.capture.save('deed-' + request_identifier + '-page-' + page, response)
}
