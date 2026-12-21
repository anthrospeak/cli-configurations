const endpoint = 'https://corstat.coronaca.gov/resource/2agx-camz.json'

// Enumerate issued permits from the city for the inclusive date range.
export async function list({ params, from, to, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const end = new Date(to + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + 1)
  const where = "issued >= '" + from + "T00:00:00' AND issued < '" + end.toISOString().slice(0, 19) + "'"
  const rows = []
  let offset = 0
  for (;;) {
    const url =
      endpoint +
      '?$select=site_apn,permit_no&$where=' +
      encodeURIComponent(where) +
      '&$order=issued,permit_no,:id&$limit=1000&$offset=' +
      offset
    const response = await tools.http.get(url)
    if (response.status !== 200) throw Error('Corona list HTTP ' + response.status)
    const page = response.json()
    for (const row of page) {
      if (typeof row.site_apn === 'string' && typeof row.permit_no === 'string' &&
          /^\d{9}$/.test(row.site_apn) && /^[A-Za-z0-9-]+$/.test(row.permit_no ?? ''))
        rows.push({ parcel_id: row.site_apn, permit_no: row.permit_no })
    }
    offset += page.length
    if (page.length < 1000) break
  }
  const gaps =
    offset === rows.length ? [] : [offset - rows.length + ' permits lacking a usable APN or number']
  return { rows, listed_count: rows.length, portal_total: offset, gaps }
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
