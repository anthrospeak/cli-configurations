const base = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
const layers = {
  RESCON: 'ODC_DEV_RESIDENTIALCONSTPERMIT_P/FeatureServer/316',
  COMMCON: 'ODC_DEV_COMMERCIALCONSTPERMIT_P/FeatureServer/317',
  DEMO: 'ODC_DEV_DEMOLITIONPERMIT_P/FeatureServer/318',
};

function day(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid issue date');
  return Date.parse(s + 'T00:00:00Z');
}

async function query(tools, code, where, detail) {
  const response = await tools.http.request({
    url: base + layers[code] + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [detail ? '*' : 'PERMIT_NUM,DATE_ISSUED'],
      orderByFields: ['PERMIT_NUM ASC'],
      returnGeometry: [detail ? 'true' : 'false'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Denver permit HTTP ' + response.status);
  const data = response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query for ' + code);
  if (detail) await tools.capture.save('permit', response);
  return data.features.map((f) => f.attributes);
}

export async function list({ from, to, params, tools }) {
  const start = day(from),
    end = day(to);
  if (Object.keys(params || {}).length || start > end) throw Error('Expected issue dates only');
  const rows = [],
    seen = new Set();
  // Denver stores issue dates at midnight UTC. A daily query is well below
  // the 2,000-row service limit. A truncated response is never accepted.
  for (let d = start; d <= end; d += 86400000) {
    const issue_date = new Date(d).toISOString().slice(0, 10);
    const next = new Date(d + 86400000).toISOString().slice(0, 10);
    const where = "DATE_ISSUED >= DATE '" + issue_date + "' AND DATE_ISSUED < DATE '" + next + "'";
    for (const code of Object.keys(layers)) {
      for (const r of await query(tools, code, where, false)) {
        const id = r.PERMIT_NUM;
        if (
          typeof id !== 'string' ||
          !/^\d{4}-(RESCON|COMMCON|DEMO)-\d+$/.test(id) ||
          id.split('-')[1] !== code ||
          seen.has(id) ||
          r.DATE_ISSUED !== d
        )
          throw Error('Invalid or duplicate permit on ' + issue_date);
        seen.add(id);
        rows.push({ request_identifier: id, issue_date });
      }
    }
  }
  return { rows, listed_count: rows.length };
}

export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier;
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join(',') !== 'issue_date,request_identifier' ||
    typeof id !== 'string' ||
    !/^\d{4}-(RESCON|COMMCON|DEMO)-\d+$/.test(id)
  )
    throw Error('Expected an unchanged Denver permit list row');
  const date = day(input.issue_date);
  const rows = await query(
    tools,
    id.split('-')[1],
    "PERMIT_NUM='" + id + "' AND DATE_ISSUED = DATE '" + input.issue_date + "'",
    true,
  );
  if (rows.length !== 1 || rows[0].PERMIT_NUM !== id || rows[0].DATE_ISSUED !== date)
    throw Error('Missing or conflicting permit');
}
