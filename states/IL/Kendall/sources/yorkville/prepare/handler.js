// Yorkville's archive labels the date only as DATE. Use it solely for listing.
const url =
  'https://maps.co.kendall.il.us/server/rest/services/Hosted/Yorkville_Permits/FeatureServer/0/query';
const validNumber = (n) =>
  typeof n === 'string' && /^[A-Z0-9][A-Z0-9.-]{1,40}$/.test(n);
const projection = 'permit__,date,parcel,location,type,improvement,permit_fee';
function request(number) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["permit__='" + number + "'"],
      outFields: [projection],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function detail(data, number) {
  const a = data?.features?.[0]?.attributes;
  return (
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    !data.exceededTransferLimit &&
    a?.permit__ === number &&
    Object.keys(a).sort().join() === projection.split(',').sort().join()
  );
}
function day(t) {
  if (
    !Number.isSafeInteger(t) ||
    t % 86400000 !== 0 ||
    t < Date.UTC(1900, 0, 1) ||
    t >= Date.UTC(2100, 0, 1)
  )
    throw Error('INVALID_DATE');
  return new Date(t).toISOString().slice(0, 10);
}
async function get(tools, req) {
  const response = await tools.http.request(req);
  if (response.status !== 200) throw Error('Permits HTTP ' + response.status);
  const data = response.json();
  if (data?.error || !Array.isArray(data?.features))
    throw Error('INVALID_PERMIT_RESPONSE');
  return { response, data };
}
function validDate(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    day(Date.parse(d + 'T00:00:00Z')) === d
  );
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !validDate(from) ||
    !validDate(to) ||
    from > to
  )
    throw Error('EXPECTED_DATES_ONLY');
  const end = new Date(Date.parse(to + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
  const where = [`date >= DATE '${from}' AND date < DATE '${end}'`];
  const rows = [],
    seen = new Set();
  const count = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: { where, returnCountOnly: ['true'], f: ['json'] },
  });
  if (count.status !== 200) throw Error('COUNT_UNAVAILABLE');
  const result = count.json(),
    total = result?.count;
  if (result?.error || !Number.isSafeInteger(total) || total < 0)
    throw Error('INVALID_COUNT');
  while (rows.length < total) {
    const { data } = await get(tools, {
      url,
      method: 'GET',
      multiValueQueryString: {
        where,
        outFields: ['permit__,date'],
        returnGeometry: ['false'],
        orderByFields: ['date ASC,permit__ ASC'],
        resultOffset: [String(rows.length)],
        resultRecordCount: ['200'],
        f: ['json'],
      },
    });
    if (!data.features.length) throw Error('INCOMPLETE_LIST');
    for (const f of data.features) {
      const number = f.attributes.permit__,
        date = day(f.attributes.date);
      if (!validNumber(number) || seen.has(number) || date < from || date > to)
        throw Error('INVALID_LIST_ROW');
      rows.push({ request_identifier: number, source_date: date });
      seen.add(number);
    }
    if (
      rows.length > total ||
      (rows.length === total && data.exceededTransferLimit)
    )
      throw Error('COUNT_MISMATCH');
  }
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}
export async function fetch({ input, params, tools }) {
  const number = input?.request_identifier;
  if (
    Object.keys(params ?? {}).length ||
    !validNumber(number) ||
    Object.keys(input).sort().join() !== 'request_identifier,source_date' ||
    !validDate(input.source_date)
  )
    throw Error('EXPECTED_LIST_ROW');
  const { response, data } = await get(tools, request(number));
  const a = data.features[0]?.attributes;
  if (!detail(data, number) || day(a.date) !== input.source_date)
    throw Error('PERMIT_DETAIL_MISMATCH');
  await tools.capture.save('permit', response);
}
