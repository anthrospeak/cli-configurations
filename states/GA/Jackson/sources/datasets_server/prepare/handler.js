const url = 'https://datasets-server.huggingface.co/filter'
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records'
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{3}[A-Z0-9]{0,2}[A-Z]?\d{3}[A-Z0-9]{0,4}$/.test(id) &&
  /[1-9]/.test(id)
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13157\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
})
// Check the same index for other parcels with this reported date and amount.
// A repeated amount cannot be attributed to this parcel without allocation evidence.
function considerationQuery(a) {
  return {
    ...query(a.parcel_apn),
    where: [
      `"county_fips"='13157' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
  }
}
function singleConsideration(result, a) {
  if (
    result.error ||
    !Number.isSafeInteger(result.num_rows_total) ||
    result.num_rows_total < 1 ||
    !Array.isArray(result.rows) ||
    result.rows.length !== Math.min(2, result.num_rows_total) ||
    result.rows.some(
      ({ row, truncated_cells }) =>
        truncated_cells?.length !== 0 ||
        row?.county_fips !== '13157' ||
        !row.parcel_apn ||
        row.last_sold_price !== a.last_sold_price ||
        row.last_sold_date !== a.last_sold_date,
    )
  )
    throw Error('Conflicting or missing price verification')
  if (result.num_rows_total !== 1) return false
  const hit = result.rows[0].row
  if (JSON.stringify(hit) !== JSON.stringify(a))
    throw Error('Price lookup returned a different parcel')
  return true
}
// A repeated coordinate may be an area centroid. Use it only if the mirror
// ties the point exclusively to the same street and unit. Never copy fields
// from another record.
function pointQuery(a) {
  if (!Number.isFinite(a.lat) || !Number.isFinite(a.lng)) throw Error('Invalid sale coordinates')
  return {
    ...query(a.parcel_apn),
    length: ['4'],
    where: [`"county_fips"='13157' AND "lat"=${a.lat} AND "lng"=${a.lng}`],
  }
}
function isSitePoint(data, a) {
  if (
    data.error ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    data.rows?.length !== Math.min(4, data.num_rows_total) ||
    data.rows.some(
      ({ row, truncated_cells }) =>
        truncated_cells?.length !== 0 ||
        row?.county_fips !== a.county_fips ||
        row.lat !== a.lat ||
        row.lng !== a.lng,
    )
  )
    throw Error('Invalid coordinate verification')
  if (data.num_rows_total > data.rows.length) return false
  if (!data.rows.some(({ row }) => row.id === a.id && row.parcel_apn === a.parcel_apn))
    throw Error('Parcel absent from coordinate check')
  const key = (r) =>
    [r.street, r.unit, r.city, r.state, r.zip]
      .map((v) =>
        String(v ?? '')
          .toUpperCase()
          .trim()
          .replace(/\bROAD\b/g, 'RD')
          .replace(/\bDRIVE\b/g, 'DR'),
      )
      .join('|')
  return data.rows.every(({ row }) => key(row) === key(a))
}
function supportedPlace(city, zip) {
  const codes = {
    ATHENS: ['30607', '30601'],
    JEFFERSON: ['30549'],
    ARCADE: ['30549'],
    COMMERCE: ['30529', '30530'],
    HOSCHTON: ['30548'],
    BRASELTON: ['30517'],
    PENDERGRASS: ['30567'],
    NICHOLSON: ['30565'],
    MAYSVILLE: ['30558'],
    TALMO: ['30575'],
    BOGART: ['30622'],
    GILLSVILLE: ['30543'],
    STATHAM: ['30666'],
    WINDER: ['30680'],
  }
  const place = city.trim().toUpperCase()
  return Object.hasOwn(codes, place) && codes[place].includes(zip)
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row
  if (
    !valid(id) ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    result.truncated_cells?.length !== 0 ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13157' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error('Missing, truncated, ambiguous or conflicting Jackson property record')
  const date = a.last_sold_date,
    price = a.last_sold_price
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    date === '1899-12-30' ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw Error('Missing or invalid recorded sale')
  return a
}

async function acquireParcel({ input, params, tools }) {
  const raw = input?.parcel_id
  if (typeof raw !== 'string' || !/^\d{3}[A-Z0-9]{0,2} {0,4}\d{3}[A-Z0-9]{0,4}$/.test(raw))
    throw Error('Invalid Jackson parcel')
  // The mirror removes the county map/block separator and field padding.
  const id = raw.replaceAll(' ', '')
  if (
    typeof id !== 'string' ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Jackson parcel_id string')

  const request = { url, method: 'GET', multiValueQueryString: query(id) }
  let response = await tools.http.request(request)
  // On a cold index the viewer can spend a request loading the dataset.
  for (
    let retry = 0;
    retry < 2 && response.status === 503 && response.json().error?.includes('index is loading');
    retry++
  )
    response = await tools.http.request(request)
  if (response.status !== 200) throw Error('Property dataset HTTP ' + response.status)
  const a = select(response.json(), id)
  await tools.capture.save('record', response)
  if (a.last_sold_price !== null) {
    const check = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: considerationQuery(a),
    })
    if (check.status !== 200) throw Error('Price lookup HTTP ' + check.status)
    singleConsideration(check.json(), a)
    await tools.capture.save('consideration', check)
  }
  const point = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: pointQuery(a),
  })
  if (point.status !== 200) throw Error('Coordinate check HTTP ' + point.status)
  isSitePoint(point.json(), a)
  await tools.capture.save('point', point)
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
