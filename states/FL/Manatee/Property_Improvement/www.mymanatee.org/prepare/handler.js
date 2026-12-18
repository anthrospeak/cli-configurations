// The County PermitData table publishes ISSUED as ISO date text, not an ArcGIS timestamp.
const url =
  'https://www.mymanatee.org/gisbads/rest/services/Permit/permitlinks/FeatureServer/1/query'

function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid permit date')
  return value
}

function selector(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    typeof row.PERMITNUM !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.\/-]*$/.test(row.PERMITNUM)
  )
    throw Error('Missing or invalid county permit identifier')
  return {
    request_identifier: row.PERMITNUM,
    object_id: String(row.OBJECTID),
    issued: date(row.ISSUED),
  }
}

async function query(tools, where, fields) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      orderByFields: ['OBJECTID ASC'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('County permit service HTTP ' + response.status)
  const result = response.json()
  if (result.error || !Array.isArray(result.features) || result.exceededTransferLimit)
    throw Error('Failed or incomplete permit response')
  return { response, records: result.features.map((f) => selector(f.attributes)) }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || date(from) > date(to))
    throw Error('Expected issue dates only')
  const records = []
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
  ) {
    const page = await query(tools, "ISSUED = '" + day + "'", 'OBJECTID,PERMITNUM,ISSUED')
    const seen = new Set()
    for (const record of page.records) {
      if (record.issued !== day || seen.has(record.object_id))
        throw Error('Unexpected or duplicate permit row')
      seen.add(record.object_id)
      records.push(record)
    }
  }
  return records
}

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).sort().join() !== 'issued,object_id,request_identifier' ||
    typeof input.object_id !== 'string' ||
    !/^[1-9]\d{0,14}$/.test(input.object_id) ||
    typeof input.request_identifier !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.\/-]*$/.test(input.request_identifier)
  )
    throw Error('Expected unchanged county permit list row')
  const where =
    'OBJECTID = ' +
    input.object_id +
    " AND PERMITNUM = '" +
    input.request_identifier +
    "' AND ISSUED = '" +
    date(input.issued) +
    "'"
  const { records, response } = await query(tools, where, '*')
  if (records.length !== 1 || Object.keys(input).some((k) => input[k] !== records[0][k]))
    throw Error('Missing or conflicting issued permit')
  await tools.capture.save('permit', response)
}
