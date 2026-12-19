async function assess(input, tools) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input,'parcel_id') || typeof input.parcel_id !== 'string' ||
      !/^(?!0{16})\d{16}$/.test(input.parcel_id))
    throw Error('Expected only a 16-digit Morgan parcel_id string')
  const parcelno = input.parcel_id.replace(/^(..)(..)(..)(.)(...)(...)(...)$/,'$1 $2 $3 $4 $5 $6.$7')
  const expressUrl = 'https://prodexpress.capturecama.com'
  async function get(method, name, params = {}) {
    await new Promise(resolve => setTimeout(resolve, 900))
    const response = await tools.http.request({
      url: expressUrl + '/Get' + method,
      method: 'POST',
      json: {
        tenantUrl: 'https://morgan.capturecama.com',
        expressUrl,
        reserved: '',
        parcelno,
        ...params,
      },
    })
    if (response.status !== 200) throw Error(method + ' HTTP ' + response.status)
    if (/access_token|sessionid|authorization|client_secret|api[_-]?key|password/i.test(response.text())) throw Error('Unexpected private response')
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
  if (!/^[1-9]\d*[A-Z]? +\S/.test(current.PropAddr1?.trim()) || current.PropState?.trim() !== 'AL')
    throw Error('Missing numbered property location')
  return { get, recordyear, years, current }
}

async function buildings(get, recordyear) {
  const rows = await get('BldgDetail', 'buildings', { recordyear })
  await get('MiscImpDetail', 'misc', { recordyear })
  if (
    new Set(rows.map((b) => b.BldgNo)).size !== rows.length ||
    rows.some((b) => !/^\d+$/.test(b.BldgNo) || !Number.isSafeInteger(b.Id))
  )
    throw Error('Invalid building identifiers')
  for (const b of rows) {
    for (const method of ['Appendage', 'ConstUnits', 'ExtFeature']) {
      await get(method + 'Detail', method.toLowerCase() + '-' + b.BldgNo, {
        recordyear,
        bldgid: b.Id,
      })
    }
  }
}

export async function fetch({ input, tools, params={}, ...extra }) {
  if (Object.keys(params).length || Object.keys(extra).length) throw Error('Only parcel_id accepted')
  const { get, recordyear, current } = await assess(input, tools)
  if (current.ReceiptNo)
    await get('TaxDetail', 'charges-' + recordyear, { recordyear, receiptnum: current.ReceiptNo })
  await get('LandDetail', 'land', { recordyear })
  await get('DeedDetail', 'deeds')
  await buildings(get, recordyear)
}
