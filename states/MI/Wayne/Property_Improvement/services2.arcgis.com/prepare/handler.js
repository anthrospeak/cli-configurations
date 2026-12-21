const endpoint =
  'https://services2.arcgis.com/qvkbeam7Wirps6zC/arcgis/rest/services/bseed_building_permits/FeatureServer/0/query';
function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid issue date');
  return Date.parse(s + 'T00:00:00Z');
}
function check(id) {
  if (typeof id !== 'string' || !/^[A-Z][A-Z0-9-]{4,39}$/.test(id))
    throw Error('Expected permit number');
}
async function query(tools, date, id) {
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: ["issued_date='" + date + "'" + (id ? " AND record_id='" + id + "'" : '')],
      outFields: [id ? '*' : 'record_id,issued_date'],
      orderByFields: ['record_id ASC'],
      outSR: ['4326'],
      returnGeometry: [id ? 'true' : 'false'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Building permits HTTP ' + response.status);
  const d = response.json();
  if (d.error || d.exceededTransferLimit || !Array.isArray(d.features))
    throw Error('Incomplete permit query');
  const rows = d.features.map((f) => f.attributes);
  if (rows.some((r) => r.issued_date !== date)) throw Error('Issue date mismatch');
  if (id) {
    if (rows.length !== 1 || rows[0].record_id !== id) throw Error('Missing or conflicting permit');
    await tools.capture.save('record', response);
  }
  return rows;
}
export async function list({ from, to, params, tools }) {
  const start = day(from),
    end = day(to);
  if (Object.keys(params || {}).length || start > end)
    throw Error('Expected issue date range only');
  const rows = [],
    seen = new Set();
  for (let d = start; d <= end; d += 86400000) {
    const issued_date = new Date(d).toISOString().slice(0, 10);
    for (const r of await query(tools, issued_date)) {
      check(r.record_id);
      if (seen.has(r.record_id)) throw Error('Duplicate permit number');
      seen.add(r.record_id);
      rows.push({ request_identifier: r.record_id, issued_date });
    }
  }
  return { rows, listed_count: rows.length };
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issued_date,request_identifier'
  )
    throw Error('Expected unchanged permit row');
  check(input.request_identifier);
  day(input.issued_date);
  await query(tools, input.issued_date, input.request_identifier);
}
