const endpoint = 'https://apps.mptsweb.com/TaxBillv2/Default.aspx'
function query(id, year, current) {
  return {
    County: ['yuba'], Asmt: [id], TaxYear: [String(year)], RollCat: ['CS'],
    RollYr: [current ? '' : String(year)], RollType: ['S'],
  }
}

async function acquireParcel({ input, params = {}, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params).length ||
      typeof input.parcel_id !== 'string' || !/^(?!0{12}$)\d{12}$/.test(input.parcel_id))
    throw Error('Expected only a 12-digit Yuba parcel_id string')
  // July-June secured roll. The search form publishes the current roll and seven prior rolls.
  const today = new Date()
  const roll = today.getUTCFullYear() - (today.getUTCMonth() < 6 ? 1 : 0)
  for (let year = roll; year >= roll - 7; year--) {
    const reply = await tools.http.request({
      url: endpoint, method: 'GET', multiValueQueryString: query(input.parcel_id, year, year === roll),
    })
    // No PDF is served for some historical queries. Only skip the report
    // service's specific error redirect. A current bill is always required.
    if (year !== roll && reply.status === 302 &&
        reply.headers.location?.toLowerCase() === '/taxbillv2/error.aspx?aspxerrorpath=/taxbillv2/default.aspx')
      continue
    if (reply.status !== 200 || reply.body.subarray(0, 5).toString() !== '%PDF-')
      throw Error('Missing secured tax bill for ' + year + ', HTTP ' + reply.status)
    await tools.capture.save('bill-' + year, reply)
  }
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
