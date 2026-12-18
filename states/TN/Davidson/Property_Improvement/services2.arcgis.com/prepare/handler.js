const base = 'https://services2.arcgis.com/HdTo6HJqh92wn4D8/arcgis/rest/services/'
const building = {
  layer: 'Building_Permits_Issued_2',
  number: 'Permit__',
  tracking: 'IVR_Trk_',
  oid: 'ObjectId',
}
const trade = { layer: 'Trade_Permits_View', number: 'PermitNumber', tracking: 'IVR_Trk', oid: 'OBJECTID' }

// Nashville local midnight, expressed in the UTC time reference of both layers.
// The rolling feeds postdate the 2007 US daylight saving rules.
function midnight(date) {
  const y = date.getUTCFullYear()
  const sunday = (month, day) =>
    Date.UTC(y, month, day + ((7 - new Date(Date.UTC(y, month, day)).getUTCDay()) % 7))
  const summer = date > sunday(2, 8) && date <= sunday(10, 1)
  return "TIMESTAMP '" + date.toISOString().slice(0, 10) + (summer ? " 05:00:00'" : " 06:00:00'")
}
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid permit date')
  return new Date(value)
}
async function query(tools, feed, where, fields, extra = {}) {
  const response = await tools.http.request({
    url: base + feed.layer + '/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: { where: [where], outFields: [fields], f: ['json'], ...extra },
  })
  if (response.status !== 200) throw Error('Metro Codes HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid Metro permit response')
  return { response, data }
}
function identity(feed, r) {
  // One IVR can appear on several parcels. Keep separate source identifiers.
  if (
    typeof r[feed.number] !== 'string' ||
    !/^[A-Z0-9-]{5,24}$/.test(r[feed.number]) ||
    !Number.isSafeInteger(r[feed.tracking]) ||
    r[feed.tracking] < 1 ||
    typeof r.Parcel !== 'string' ||
    !/^(?:\d{5}[A-Z0-9]{6,10}|RIGHT-OF-WAY)$/.test(r.Parcel)
  )
    throw Error('Invalid Metro permit identifiers')
  return { [feed.number]: r[feed.number], [feed.tracking]: String(r[feed.tracking]), Parcel: r.Parcel }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Only issue dates are supported')
  const first = day(from),
    last = day(to)
  if (last < first) throw Error('Reversed date range')
  last.setUTCDate(last.getUTCDate() + 1)
  const where = 'Date_Issued >= ' + midnight(first) + ' AND Date_Issued < ' + midnight(last)
  const rows = [],
    seen = new Set()
  for (const feed of [building, trade]) {
    let offset = 0,
      lastId = -1
    while (true) {
      const { data } = await query(
        tools,
        feed,
        where,
        [feed.oid, feed.number, feed.tracking, 'Parcel'].join(','),
        {
          returnGeometry: ['false'],
          orderByFields: [feed.oid + ' ASC'],
          resultOffset: [String(offset)],
          resultRecordCount: ['1000'],
        },
      )
      for (const feature of data.features) {
        const oid = feature.attributes[feed.oid]
        if (!Number.isSafeInteger(oid) || oid <= lastId) throw Error('Unstable permit pagination')
        lastId = oid
        const row = identity(feed, feature.attributes)
        const key = JSON.stringify(row)
        // A permit may appear once per contact. Fetch captures every such row.
        if (seen.has(key)) continue
        seen.add(key)
        rows.push(row)
      }
      if (!data.exceededTransferLimit) break
      if (!data.features.length) throw Error('Incomplete Metro permits page')
      offset += data.features.length
    }
  }
  return { rows, listed_count: rows.length }
}

function checkRows(data, oid) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw Error('Missing or incomplete Metro permit')
  const first = data.features[0].attributes
  for (const { attributes: row } of data.features.slice(1)) {
    // Additional contacts can repeat an otherwise identical permit.
    for (const key of new Set([...Object.keys(first), ...Object.keys(row)])) {
      if (key !== oid && key !== 'Contact' && row[key] !== first[key])
        throw Error('Conflicting Metro permit rows')
    }
  }
  return first
}

export async function fetch({ input, params, tools }) {
  const feed = input?.Permit__ !== undefined ? building : trade
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).length !== 3 ||
    typeof input[feed.tracking] !== 'string' ||
    !/^[1-9]\d*$/.test(input[feed.tracking])
  )
    throw Error('Expected exactly one Metro permit list row')
  const row = identity(feed, { ...input, [feed.tracking]: Number(input[feed.tracking]) })
  const where =
    feed.number +
    "='" +
    row[feed.number] +
    "' AND " +
    feed.tracking +
    '=' +
    row[feed.tracking] +
    " AND Parcel='" +
    row.Parcel +
    "' AND Date_Issued IS NOT NULL"
  const { response, data } = await query(tools, feed, where, '*')
  const r = checkRows(data, feed.oid)
  if (
    JSON.stringify(identity(feed, r)) !== JSON.stringify(row) ||
    !(r.Date_Issued > 0) ||
    !r.Address ||
    !r.City ||
    r.State !== 'TN' ||
    !(feed === trade ? r.Zip : r.ZIP)
  )
    throw Error('Missing, ambiguous or conflicting issued permit or situs')
  await tools.capture.save('permit', response)
}
