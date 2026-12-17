function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{14}$/.test(id)) throw Error('Expected a 14-digit Sacramento APN string')
  return id
}


const endpoint = 'https://services1.arcgis.com/5NARefyPVtAeuJPU/arcgis/rest/services/Permits/FeatureServer/0/query'

async function issued(tools, id, objectId, limit, offset = 0) {
  let where = "Parcel_Number='" + id + "' AND ISSUED_DATE IS NOT NULL"
  if (objectId != null) {
    if (!/^\d+$/.test(String(objectId))) throw Error('Invalid ArcGIS object ID')
    where += ' AND OBJECTID=' + objectId
  }
  const response = await tools.http.request({
    url: endpoint,
    multiValueQueryString: {
      where: [where], returnGeometry: ['false'], f: ['json'],
      outFields: ['OBJECTID,Application,Parcel_Number,Address,Application_Type,Application_Status,ActivityCode,APPLIED_DATE,ISSUED_DATE,FINALED_DATE'],
      orderByFields: ['ISSUED_DATE DESC,OBJECTID DESC'],
      resultRecordCount: [String(limit)], resultOffset: [String(offset)],
    },
  })
  if (response.status !== 200) throw Error('County permits HTTP ' + response.status)
  const page = response.json()
  if (page?.error || !Array.isArray(page?.features)) throw Error('Invalid county permit response')
  const records = page.features.map(feature => feature.attributes)
  if (records.some(r => r.Parcel_Number !== id || !r.Application || !Number.isFinite(r.ISSUED_DATE))) {
    throw Error('Invalid permit or parcel mismatch')
  }
  return { response, records, more: page.exceededTransferLimit }
}

// Expand each APN into individual issued permits. A direct seed fetch takes the newest one.
export async function list({ params, tools }) {
  const seeds = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(seeds)) throw Error('Pass seed rows or parcel_ids in --params')
  const rows = []
  for (const seed of seeds) {
    const id = parcelId(seed)
    const seen = new Set()
    for (;;) {
      const { records, more } = await issued(tools, id, null, 500, seen.size)
      for (const record of records) {
        if (seen.has(record.OBJECTID)) throw Error('Repeated county permit page')
        seen.add(record.OBJECTID)
        rows.push({
          request_identifier: id, object_id: record.OBJECTID, permit_number: record.Application,
        })
      }
      if (!more) break
      if (!records.length) throw Error('Incomplete permit results')
    }
  }
  return rows
}

export async function fetch({ input, tools }) {
  const { response, records } = await issued(tools, parcelId(input), input.object_id, 1)
  if (records.length !== 1 || (input.permit_number != null && input.permit_number !== records[0].Application)) {
    throw Error('No matching issued county permit')
  }
  await tools.capture.save('permit', response)
}
