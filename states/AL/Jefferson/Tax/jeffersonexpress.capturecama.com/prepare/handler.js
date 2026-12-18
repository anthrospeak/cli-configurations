async function assess(input, tools) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{16}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 16-digit parcel_id string')
  // The portal uses spaces and a decimal point in Jefferson parcel numbers.
  const parcelno = input.parcel_id.replace(
    /^(..)(..)(..)(.)(...)(...)(...)$/,
    '$1 $2 $3 $4 $5 $6.$7',
  )
  const expressUrl = 'https://jeffersonexpress.capturecama.com'
  async function get(method, name, params = {}) {
    const response = await tools.http.request({
      url: expressUrl + '/Get' + method,
      method: 'POST',
      json: {
        tenantUrl: 'https://eringcapture.jccal.org',
        expressUrl,
        reserved: '',
        parcelno,
        ...params,
      },
    })
    if (response.status !== 200) throw Error(method + ' HTTP ' + response.status)
    const rows = response.json()
    if (
      !Array.isArray(rows) ||
      rows.some(
        (r) =>
          (name !== 'years' && !r.ParcelNo && !r.ParcelNum) ||
          [r.ParcelNo, r.ParcelNum].some(
            (v) => v != null && (typeof v !== 'string' || v.trim() !== parcelno),
          ) ||
          (params.recordyear && name !== 'payments' && r.RecordYear !== params.recordyear),
      ) ||
      (method === 'ParcelDetail' && rows.length !== 1)
    )
      throw Error('Invalid ' + method + ' response')
    await tools.capture.save(name, response)
    return rows
  }
  const years = await get('ParcelSpecificSearchYears', 'years', { proptype: 'RP' })
  const values = years.map((r) => r.RecordYear)
  if (
    !values.length ||
    values.some((y) => !Number.isInteger(y) || y < 1900) ||
    new Set(values).size !== values.length
  )
    throw Error('Missing or ambiguous assessment years')
  const recordyear = Math.max(...values)
  const [current] = await get('ParcelDetail', 'current', { recordyear })
  return { get, recordyear, years, current }
}

export async function fetch({ input, tools }) {
  const { get, recordyear, years, current } = await assess(input, tools)
  await get('TaxPmts', 'payments', { recordyear })
  await get('OwnershipHistory', 'rolls')
  for (const { RecordYear: y } of years) {
    const card =
      y === recordyear ? current : (await get('ParcelDetail', 'year-' + y, { recordyear: y }))[0]
    if (card?.ReceiptNo)
      await get('TaxDetail', 'charges-' + y, { recordyear: y, receiptnum: card.ReceiptNo })
  }
}
