function parcelId(row) {
  const raw = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier?.split(':')[0]
  if (typeof raw !== 'string') throw Error('Osceola parcel ID must be text')
  const id = raw.trim().toUpperCase().replace(/-/g, '')
  if (!/^\d{6}[A-Z0-9]{12}$/.test(id)) throw Error('Invalid Osceola parcel ID')
  return id
}

const layers = {
  A: 'New_Construction_A_Permits/FeatureServer/7',
  P: 'New_Construction_P_Permits/FeatureServer/6',
}

async function query(tools, id, kind, permit) {
  const url = 'https://services6.arcgis.com/9zKHLCgIwu2HFA5O/arcgis/rest/services/' + layers[kind] + '/query'
  const where = "Parcel = '" + id + "'" + (permit ? " AND Record_ID = '" + permit + "'" : '')
  const response = await tools.http.request({
    method: 'GET', url,
    multiValueQueryString: { where: [where], outFields: ['*'], returnGeometry: ['false'], f: ['json'] },
  })
  if (response.status !== 200) throw Error('Osceola permits HTTP ' + response.status)
  const result = response.json()
  if (result.error || result.exceededTransferLimit || !Array.isArray(result.features)) {
    throw Error('Failed or incomplete permit query for layer ' + kind)
  }
  const rows = result.features.map(f => f.attributes)
  for (const row of rows) {
    if (row.Parcel !== id || !/^[AP]\d+-\d+$/.test(row.Record_ID) || row.Record_ID[0] !== kind ||
        !Number.isFinite(row.File_Date) || (permit && row.Record_ID !== permit)) {
      throw Error('Unexpected Osceola permit identity or filing date')
    }
  }
  return { rows, response }
}

async function permits(tools, id) {
  const a = await query(tools, id, 'A')
  const p = await query(tools, id, 'P')
  return [...a.rows, ...p.rows]
}

// Emit one group per permit. File_Date is the application date, not the issue date.
export async function list({ params, from, to, tools }) {
  const seeds = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(seeds) || !seeds.length) throw Error('Supply params.rows or params.parcel_ids')
  const rows = []
  for (const seed of seeds) {
    const id = parcelId(seed)
    for (const row of await permits(tools, id)) {
      const day = new Date(row.File_Date).toISOString().slice(0, 10)
      if (day >= from && day <= to) {
        rows.push({ parcel_id: id, permit_number: row.Record_ID, request_identifier: id + ':' + row.Record_ID })
      }
    }
  }
  return rows
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  let number = input.permit_number ?? input.request_identifier?.split(':')[1]
  if (number == null) {
    // A parcel-only fetch selects the latest filing across both county layers.
    const records = await permits(tools, id)
    records.sort((a, b) => b.File_Date - a.File_Date || b.Record_ID.localeCompare(a.Record_ID))
    if (!records.length) throw Error('No permits found for this parcel in the A or P layers')
    number = records[0].Record_ID
  }
  if (!/^[AP]\d+-\d+$/.test(number)) throw Error('Invalid Osceola permit number')
  const result = await query(tools, id, number[0], number)
  if (result.rows.length !== 1) throw Error('Expected one permit for this parcel and permit number')
  await tools.capture.save('permit', result.response)
}
