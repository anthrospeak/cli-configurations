// Original permit address only. Exclude geocoder matches and contact fields.
const url =
  'https://services.arcgis.com/fOr4AY8t0ujnJsua/arcgis/rest/services/Permits010107_12312017/FeatureServer/0/query';
const fields = 'PERMIT_NO,ISSUED,SITE_ADDR,PermitType,PermitSubType'.split(',');
const validNumber = (s) =>
  typeof s === 'string' && /^[A-Z]{2,6}[0-9]{4}-[0-9]{3,6}$/.test(s);
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
function issued(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms % 86400000 !== 0 ||
    ms < 0 ||
    ms > 253402214400000
  )
    return null;
  return new Date(ms).toISOString().slice(0, 10);
}
function request(id, day) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PERMIT_NO='" + id + "' AND ISSUED = DATE '" + day + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id, day) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.PERMIT_NO === id &&
    issued(a.ISSUED) === day &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function list({ from, to, params, tools }) {
  if (
    !validDate(from) ||
    !validDate(to) ||
    from > to ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_DATE_RANGE');
  const where = [
    "ISSUED >= DATE '" +
      from +
      "' AND ISSUED < DATE '" +
      new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10) +
      "'",
  ];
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
    });
    if (r.status !== 200) throw Error('PERMIT_QUERY_FAILED');
    const data = r.json();
    if (!data || data.error) throw Error('INVALID_PERMIT_LIST');
    return data;
  }
  const { count } = await query({ returnCountOnly: ['true'] });
  if (!Number.isSafeInteger(count) || count < 0) throw Error('MISSING_COUNT');
  const rows = [],
    seen = new Set();
  while (rows.length < count) {
    const page = await query({
      outFields: ['PERMIT_NO,ISSUED'],
      orderByFields: ['PERMIT_NO ASC'],
      resultOffset: [String(rows.length)],
      resultRecordCount: ['1000'],
    });
    if (!Array.isArray(page.features) || !page.features.length)
      throw Error('INCOMPLETE_PAGE');
    for (const f of page.features) {
      const id = f.attributes?.PERMIT_NO,
        day = issued(f.attributes?.ISSUED);
      if (!validNumber(id) || !day || day < from || day > to || seen.has(id))
        throw Error('INVALID_OR_DUPLICATE_PERMIT');
      rows.push({ request_identifier: id, issued: day });
      seen.add(id);
    }
    if (
      rows.length > count ||
      Boolean(page.exceededTransferLimit) !== rows.length < count
    )
      throw Error('COUNT_CONFLICT');
  }
  return {
    rows,
    portal_total: count,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    day = input?.issued;
  if (
    !validNumber(id) ||
    !validDate(day) ||
    Object.keys(input).length !== 2 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_LIST_ROW');
  const r = await tools.http.request(request(id, day));
  if (r.status !== 200 || !exact(r.json(), id, day))
    throw Error('INVALID_PERMIT_RESPONSE');
  await tools.capture.save('permit', r);
}
