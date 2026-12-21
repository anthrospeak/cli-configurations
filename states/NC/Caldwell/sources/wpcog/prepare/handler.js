const pin = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
// WPCOG's date2 is the reporting month, never a permit issue date.
const url =
  'https://services1.arcgis.com/HFXT3ZVvUhhNGNnw/arcgis/rest/services/Caldwell_2010to2024_Res/FeatureServer/1/query'
const keys =
  'USER_ISSUER,USER_PERMIT_,USER_PIN,USER_YEAR,USER_MONTH,date2,USER_TYPE,USER_RESTYPE,USER_STATUS'
const fields = (keys + ',USER_ADDRESS,USER_CITYZIP,USER_ZIP_CODE').split(',')
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s
const number = (s) => typeof s === 'string' && /^\d{2,4}-\d{1,8}$/.test(s)
function reported(a) {
  const ms = a?.date2
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 253402214400000) return null
  const d = new Date(ms)
  const months =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(
      ' ',
    )
  if (
    d.getUTCDate() !== 1 ||
    d.getUTCFullYear() !== a.USER_YEAR ||
    months[d.getUTCMonth()] !== a.USER_MONTH
  )
    return null
  return d.toISOString().slice(0, 10)
}
function eligible(a) {
  return (
    a?.USER_ISSUER === 'CALDWELL' &&
    number(a.USER_PERMIT_) &&
    pin(a.USER_PIN) &&
    a.USER_TYPE === 'RESIDENTIAL' &&
    a.USER_RESTYPE === 'SF' &&
    a.USER_STATUS === 'NEW'
  )
}
function request(id, parcel, day) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        `USER_ISSUER='CALDWELL' AND USER_PERMIT_='${id}' AND USER_PIN='${parcel}' AND date2 >= DATE '${day}' AND date2 < DATE '${nextDay(day)}'`,
      ],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function nextDay(day) {
  return new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
}
function exact(d, id, parcel, day) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    eligible(a) &&
    a.USER_PERMIT_ === id &&
    a.USER_PIN === parcel &&
    reported(a) === day &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
export async function list({ from, to, params, tools }) {
  if (
    !validDate(from) ||
    !validDate(to) ||
    from > to ||
    to === '9999-12-31' ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_DATE_RANGE')
  const where = [`date2 >= DATE '${from}' AND date2 < DATE '${nextDay(to)}'`]
  async function query(options) {
    const r = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: {
        where,
        returnGeometry: ['false'],
        f: ['json'],
        ...options,
      },
    })
    if (r.status !== 200) throw Error('PERMIT_QUERY_FAILED')
    const d = r.json()
    if (!d || d.error) throw Error('INVALID_PERMIT_LIST')
    return d
  }
  const { count } = await query({ returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('MISSING_COUNT')
  const rows = [],
    seen = new Set()
  let offset = 0
  while (offset < count) {
    const page = await query({
      outFields: [keys],
      orderByFields: ['date2,OBJECTID'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
    })
    if (!Array.isArray(page.features) || !page.features.length)
      throw Error('INCOMPLETE_PAGE')
    for (const { attributes: a } of page.features) {
      if (!eligible(a)) continue
      const day = reported(a),
        id = a.USER_PERMIT_
      if (!day || day < from || day > to || seen.has(id))
        throw Error('INVALID_OR_DUPLICATE_PERMIT')
      rows.push({
        request_identifier: id,
        parcel_id: a.USER_PIN,
        report_date: day,
      })
      seen.add(id)
    }
    offset += page.features.length
    if (
      offset > count ||
      Boolean(page.exceededTransferLimit) !== offset < count
    )
      throw Error('COUNT_CONFLICT')
  }
  return {
    rows,
    portal_total: count,
    listed_count: rows.length,
    truncated: false,
    gaps:
      count === rows.length
        ? []
        : [
            String(count - rows.length) +
              ' outside supported Caldwell residential coverage',
          ],
  }
}
export async function fetch({ input, params, tools }) {
  const {
    request_identifier: id,
    parcel_id: parcel,
    report_date: day,
  } = input ?? {}
  if (
    !number(id) ||
    !pin(parcel) ||
    !validDate(day) ||
    !day.endsWith('-01') ||
    Object.keys(input).length !== 3 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_LIST_ROW')
  const r = await tools.http.request(request(id, parcel, day))
  if (r.status !== 200 || !exact(r.json(), id, parcel, day))
    throw Error('INVALID_PERMIT_RESPONSE')
  await tools.capture.save('permit', r)
}
