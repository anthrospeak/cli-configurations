// City of Providence, Rhode Island. Only the property address projection is allowed.
// FY2024 Property Tax Roll, https://data.providenceri.gov/d/xvti-7dtw (ODC-By 1.0).
const url = 'https://data.providenceri.gov/resource/xvti-7dtw.json'
const fields = 'tax_map,unit,civic,street,suffix,formated_address,total_assmt,total_exempt,total_taxes,city,zip_postal'

export async function fetch({input, params, tools}) {
  const keys = Object.keys(input || {})
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      Object.keys(params || {}).length) throw Error('INVALID_SELECTOR')
  const id = input[keys[0]]
  if (typeof id !== 'string' || !/^\d{3}-\d{4}-\d{4}$/.test(id) || id === '000-0000-0000')
    throw Error('INVALID_TAX_MAP')
  const res = await tools.http.request({
    url, method: 'GET', multiValueQueryString: {$select: [fields], tax_map: [id], $limit: ['2']},
  })
  if (res.status !== 200) throw Error('ROLL_HTTP_ERROR')
  const rows = res.json()
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.tax_map !== id ||
      Object.keys(rows[0]).some(k => !fields.split(',').includes(k)))
    throw Error('EXPECTED_SINGLE_PROJECTED_PARCEL')
  await tools.capture.save('assessment', res)
}
