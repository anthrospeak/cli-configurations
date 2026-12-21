// The historical PM series retains complete numbers. Newer record numbers
// in this layer are truncated and can repeat across unrelated sites.
const endpoint =
  'https://gis.fortlauderdale.gov/arcgis/rest/services/GeneralPurpose/gisdata/MapServer/27/query';
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid application date');
  return value;
}
function filing(row) {
  if (
    !Number.isSafeInteger(row.SUBMITDT) ||
    row.SUBMITDT <= 0 ||
    !/^PM-\d{8}$/.test(row.PERMITID) ||
    !['Complete', 'Issued'].includes(row.PERMITSTAT)
  )
    throw Error('Invalid historical permit');
  return new Date(row.SUBMITDT).toISOString().slice(0, 10);
}
async function query(tools, where, listing) {
  const reply = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      where: [where],
      outFields: [listing ? 'PERMITID,SUBMITDT,PERMITSTAT' : '*'],
      ...(listing ? { orderByFields: ['PERMITID ASC'] } : {}),
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (reply.status !== 200) throw Error('Fort Lauderdale permits HTTP ' + reply.status);
  const data = reply.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Failed or truncated permit response; narrow the date range');
  return { reply, rows: data.features.map((f) => f.attributes) };
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || date(from) > date(to))
    throw Error('Expected application dates only');
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const where =
    "SUBMITDT >= DATE '" +
    from +
    "' AND SUBMITDT < DATE '" +
    end +
    "' AND PERMITID LIKE 'PM-%' AND PERMITSTAT IN ('Complete','Issued')";
  const { rows } = await query(tools, where, true);
  const seen = new Set();
  return rows.map((row) => {
    const filed = filing(row);
    if (filed < from || filed > to || seen.has(row.PERMITID))
      throw Error('Out-of-range or ambiguous permit');
    seen.add(row.PERMITID);
    return { request_identifier: row.PERMITID, application_date: filed };
  });
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier;
  if (
    Object.keys(params ?? {}).length ||
    typeof id !== 'string' ||
    !/^PM-\d{8}$/.test(id) ||
    Object.keys(input).sort().join() !== 'application_date,request_identifier'
  )
    throw Error('Expected the unchanged permit list row');
  const filed = date(input.application_date);
  const { reply, rows } = await query(tools, "PERMITID = '" + id + "'", false);
  if (
    rows.length !== 1 ||
    rows[0].PERMITID !== id ||
    filing(rows[0]) !== filed ||
    !rows[0].FULLADDR?.trim()
  )
    throw Error('Missing, ambiguous or mismatched permit');
  await tools.capture.save('permit', reply);
}
