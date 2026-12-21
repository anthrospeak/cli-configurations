// City of Bend Permitting Table. ApplicationNumber is the city's tracking
// number. Use the published UTC issue day as an additional consistency check.
const source = 'bend';
const url =
  'https://services5.arcgis.com/JisFYcK2mIVg9ueP/arcgis/rest/services/Permitting_Table/FeatureServer/0/query';
const fields =
  'ApplicationNumber,ApplicationDate,IssueDate,DateFinaled,TypeDesc,StatusDesc,Address,TAXLOT';
const valid = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9./_-]{0,19}$/.test(id);
function day(value) {
  if (!Number.isSafeInteger(value)) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 1900 && d.getUTCFullYear() <= 9998
    ? d.toISOString().slice(0, 10)
    : null;
}
const date = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && day(Date.parse(s)) === s;
function windowFilter(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  return "IssueDate >= DATE '" + from + "' AND IssueDate < DATE '" + next + "'";
}
function request(id, issued) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["ApplicationNumber='" + id + "' AND " + windowFilter(issued, issued)],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    !date(issued) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false;
  const a = data.features[0]?.attributes;
  return (
    a?.ApplicationNumber === id &&
    day(a.IssueDate) === issued &&
    Object.keys(a).length === fields.split(',').length &&
    fields.split(',').every((k) => Object.hasOwn(a, k))
  );
}
export async function list({ from, to, params, tools }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('INVALID_DATE_RANGE');
  async function query(options) {
    const res = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: { where: [windowFilter(from, to)], f: ['json'], ...options },
    });
    if (res.status !== 200) throw Error('PERMIT_LIST_UNAVAILABLE');
    const data = res.json();
    if (!data || data.error) throw Error('PERMIT_LIST_UNAVAILABLE');
    return data;
  }
  const { count } = await query({ returnCountOnly: ['true'] });
  if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_PERMIT_COUNT');
  const rows = [],
    seen = new Set();
  for (let offset = 0; offset < count; offset += 500) {
    const page = await query({
      outFields: ['ApplicationNumber,IssueDate'],
      orderByFields: ['IssueDate ASC,ApplicationNumber ASC'],
      returnGeometry: ['false'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
    });
    if (
      !Array.isArray(page.features) ||
      page.features.length !== Math.min(count - offset, 500) ||
      (page.exceededTransferLimit && offset + 500 >= count)
    )
      throw Error('INCOMPLETE_PERMIT_LIST');
    for (const feature of page.features) {
      const a = feature?.attributes,
        id = a?.ApplicationNumber,
        issued = day(a?.IssueDate);
      if (!valid(id) || !issued || issued < from || issued > to || seen.has(id))
        throw Error('INVALID_PERMIT_ROW');
      seen.add(id);
      rows.push({ request_identifier: id, issued });
    }
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false, gaps: [] };
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued;
  if (
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issued,request_identifier' ||
    !valid(id) ||
    !date(issued) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PERMIT_ROW');
  const reply = await tools.http.request(request(id, issued));
  if (reply.status !== 200 || !exact(reply.json(), id, issued))
    throw Error('INVALID_PERMIT_RESPONSE');
  await tools.capture.save(source, reply);
}
