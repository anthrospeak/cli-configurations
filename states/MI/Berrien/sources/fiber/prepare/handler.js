const service =
  'https://services5.arcgis.com/v2WhhBBaFU3T6oWm/arcgis/rest/services/';
const pinOK = (s) =>
  typeof s === 'string' && /^11-\d{2}-\d{4}-\d{4}-\d{2}-\d$/.test(s);
function query(path, where, fields, options = {}) {
  return {
    url: service + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
      ...options,
    },
  };
}
function one(data, fields) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null;
  const a = data.features[0]?.attributes;
  return a && Object.keys(a).sort().join() === fields.split(',').sort().join()
    ? a
    : null;
}
// Two township layers of the BCBIT fiber map. The countywide copy overlaps
// Watervliet. A route permit can be associated with more than one PIN.
const townships = ['hagar', 'watervliet'];
const fiberFields = 'PIN,PermitNumber,DatePermitIssued';
const layer = (town) => town + '_twp_permits_20230419/FeatureServer/0';
function validDay(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function fiberKey(town, a) {
  if (
    !townships.includes(town) ||
    !pinOK(a?.PIN) ||
    typeof a.PermitNumber !== 'string' ||
    !/^U-\d{4}-\d+$/.test(a.PermitNumber) ||
    !Number.isSafeInteger(a.DatePermitIssued) ||
    a.DatePermitIssued % 86400000 !== 0 ||
    a.DatePermitIssued <= 0 ||
    a.DatePermitIssued > Date.now()
  )
    return null;
  return [
    town,
    a.PIN,
    a.PermitNumber,
    new Date(a.DatePermitIssued).toISOString().slice(0, 10),
  ].join('_');
}
function fiberRequest(key) {
  if (typeof key !== 'string') return null;
  const [town, pin, num, day] = key.split('_');
  if (
    !validDay(day) ||
    fiberKey(town, {
      PIN: pin,
      PermitNumber: num,
      DatePermitIssued: Date.parse(day),
    }) !== key
  )
    return null;
  return query(
    layer(town),
    "PIN='" +
      pin +
      "' AND PermitNumber='" +
      num +
      "' AND DatePermitIssued = DATE '" +
      day +
      "'",
    fiberFields,
  );
}
async function get(tools, req) {
  const response = await tools.http.request(req);
  if (response.status !== 200) throw Error('FIBER_UNAVAILABLE');
  const data = response.json();
  if (!data || data.error || data.exceededTransferLimit)
    throw Error('INVALID_FIBER_RESPONSE');
  return { response, data };
}
export async function list({ from, to, params, tools }) {
  if (
    !validDay(from) ||
    !validDay(to) ||
    from > to ||
    Object.keys(params ?? {}).length
  )
    throw Error('EXPECTED_DATES_ONLY');
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const where =
    "DatePermitIssued >= DATE '" +
    from +
    "' AND DatePermitIssued < DATE '" +
    next +
    "'";
  const rows = [],
    seen = new Set();
  let total = 0;
  for (const town of townships) {
    const path = layer(town);
    const {
      data: { count },
    } = await get(tools, {
      url: service + path + '/query',
      method: 'GET',
      multiValueQueryString: {
        where: [where],
        returnCountOnly: ['true'],
        f: ['json'],
      },
    });
    if (!Number.isSafeInteger(count) || count < 0 || count > 1000)
      throw Error('INVALID_COUNT_OR_NARROW_DATES');
    total += count;
    if (!count) continue;
    const { data } = await get(
      tools,
      query(path, where, fiberFields, {
        orderByFields: ['DatePermitIssued ASC,PermitNumber ASC,PIN ASC'],
        resultRecordCount: ['1000'],
      }),
    );
    if (!Array.isArray(data.features) || data.features.length !== count)
      throw Error('INCOMPLETE_DATE_LIST');
    for (const row of data.features) {
      const key = fiberKey(town, row?.attributes);
      if (
        !key ||
        key.slice(-10) < from ||
        key.slice(-10) > to ||
        seen.has(key.slice(town.length))
      )
        throw Error('INVALID_OR_DUPLICATE_ROW');
      seen.add(key.slice(town.length));
      rows.push({ request_identifier: key });
    }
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
  const key = input?.request_identifier,
    req = fiberRequest(key);
  if (
    !req ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('EXPECTED_LIST_ROW');
  const { response, data } = await get(tools, req);
  if (fiberKey(key.split('_')[0], one(data, fiberFields)) !== key)
    throw Error('FIBER_MISMATCH');
  await tools.capture.save('fiber', response);
}
