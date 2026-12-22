const endpoint = 'https://corstat.coronaca.gov/resource/2agx-camz.json'

// Count every issued row to check paging. Only permits with a nine-digit APN
// can be fetched by this source. A missing number on an eligible row is a gap.
export async function list({ params, from, to, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const end = new Date(to + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + 1)
  const where = "issued >= '" + from + "T00:00:00' AND issued < '" + end.toISOString().slice(0, 19) + "'"
  async function query(select, page = '') {
    const url = endpoint + '?$select=' + encodeURIComponent(select) +
      '&$where=' + encodeURIComponent(where) + page
    const response = await tools.http.get(url)
    if (response.status !== 200) throw Error('Corona list HTTP ' + response.status)
    const result = response.json()
    if (!Array.isArray(result)) throw Error('Invalid Corona list response')
    return result
  }

  const counts = await query('count(*) as total')
  const total = counts[0]?.total
  if (counts.length !== 1 || typeof total !== 'string' || !/^\d+$/.test(total) ||
      !Number.isSafeInteger(Number(total))) throw Error('Invalid Corona list count')

  const rows = []
  const seen = new Set()
  const permits = new Set()
  const limit = 1000
  for (let offset = 0; offset < Number(total); offset += limit) {
    // Respect CorStat's one-second delay between listing requests.
    await new Promise(resolve => setTimeout(resolve, 1000))
    const page = await query(':id as row_id,site_apn,permit_no',
      '&$order=issued,permit_no,:id&$limit=' + limit + '&$offset=' + offset)
    if (page.length !== Math.min(limit, Number(total) - offset))
      throw Error('Incomplete Corona permit page')
    for (const row of page) {
      if (typeof row?.row_id !== 'string' || !row.row_id.trim() || seen.has(row.row_id))
        throw Error('Missing or repeated Corona row ID')
      seen.add(row.row_id)
      if (typeof row.site_apn !== 'string' || !/^\d{9}$/.test(row.site_apn)) continue
      if (typeof row.permit_no !== 'string' || !/^[A-Za-z0-9-]+$/.test(row.permit_no))
        throw Error('Invalid Corona permit number')
      const key = row.site_apn + ':' + row.permit_no
      if (permits.has(key)) throw Error('Duplicate Corona permit for APN')
      permits.add(key)
      rows.push({ parcel_id: row.site_apn, permit_no: row.permit_no })
    }
  }
  const excluded = seen.size - rows.length
  if (excluded)
    tools.logger?.info?.('Corona ' + from + '..' + to + ' excluded ' + excluded +
      ' of ' + seen.size + ' permits without a nine-digit APN')
  return { rows, listed_count: rows.length, portal_total: rows.length, gaps: [] }
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const { parcel_id: id, permit_no: permit } = input
  if (Object.keys(input).length !== 2 || typeof id !== 'string' || !/^\d{9}$/.test(id) ||
      typeof permit !== 'string' || !/^[A-Za-z0-9-]+$/.test(permit)) throw Error('Expected the Corona list row')
  const where = "site_apn='" + id + "' AND issued IS NOT NULL AND permit_no='" + permit + "'"
  const url =
    endpoint +
    '?$where=' +
    encodeURIComponent(where) +
    '&$select=permit_no,applied,issued,permittype,permitsubtype,status,site_apn,site_addr,site_city,site_state,site_zip' +
    '&$order=issued%20DESC,permit_no%20DESC&$limit=2'
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Corona CorStat HTTP ' + response.status)
  const rows = response.json()
  if (
    rows.length !== 1 ||
    rows[0].site_apn !== id ||
    !rows[0].permit_no ||
    (permit && rows[0].permit_no !== permit)
  )
    throw Error('No matching issued Corona permit')
  await tools.capture.save('permit', response)
}
